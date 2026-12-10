'use client';

import { isSystemLv1User } from '@/lib/permission-utils';
  
import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link'; 
import { usePathname } from 'next/navigation';
import { saveAs } from 'file-saver';
import { getKSTDateString, formatKSTCalendarLabel } from '@/utils/dateUtils';
import { downloadSurveyQuestionnaireOriginalExcel } from '@/lib/survey-questionnaire-original-excel';
  
type QuestionType = 'CHOICE_SINGLE' | 'CHOICE_MULTI' | 'TEXT_SHORT' | 'TEXT_LONG' | 'SCALE' | 'FILE' | 'SEARCH_ADDRESS' | 'CALENDAR' | 'SECTION';
  
interface SurveyOption {
  label: string;
  imageUrl?: string;
  referenceLink?: string; 
  goToSectionId?: string;
  stockLimit?: number | null; // 🚀 신규 추가: 사은품/물품별 한정 재고 제한 수량
}
     
interface Question {
  id: string;
  type: QuestionType;
  title: string;
  isRequired: boolean;
  /** 결과 분석 다운로드에 포함 여부 (품목 선택 등). 주소·이름 등은 기본 비허용 */
  allowAnalysis?: boolean;
  options?: SurveyOption[]; 
  scaleMax?: number;  
  templateFileName?: string; 
  templateFileData?: string; 
  questionImageUrl?: string; 
  dummyDateValue?: string;
  zipCode?: string;
  roadAddress?: string;
  detailAddress?: string;
  description?: string;
  referenceLink?: string;
  goToSectionId?: string;
}

/** 선택·만족도는 기본 허용, 주소·이름 등 개인정보는 기본 비허용 */
const defaultAllowAnalysis = (type: QuestionType) =>
  type === 'CHOICE_SINGLE' || type === 'CHOICE_MULTI' || type === 'SCALE';

const stripTitleOrderPrefix = (title: string) => String(title || '').replace(/^\d+\.\s*/, '');

const applyTitleOrderPrefixes = (list: Question[]) => {
  let n = 1;
  return list.map((q) => {
    if (q.type === 'SECTION') return q;
    return { ...q, title: `${n++}. ${stripTitleOrderPrefix(q.title)}` };
  });
};

const clearTitleOrderPrefixes = (list: Question[]) =>
  list.map((q) => (q.type === 'SECTION' ? q : { ...q, title: stripTitleOrderPrefix(q.title) }));
  
export default function AdminDeliveryBuilderModule() {
  const pathname = usePathname();
  const [surveyId, setSurveyId] = useState<string | null>(null);
  const [surveyStatus, setSurveyStatus] = useState<string | null>(null);
  const [surveyMeta, setSurveyMeta] = useState<{
    title?: string;
    code?: string;
    isAnonymous?: boolean;
    target?: string;
    startDate?: string;
    endDate?: string;
    endTime?: string;
    deliveryType?: string;
  } | null>(null);
  const [fromHistory, setFromHistory] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [orderApplied, setOrderApplied] = useState(false);
  /** false = 편집 제한 → 상단 3버튼(순서일괄부여/초기화/저장)만 비활성 */
  const [canEdit, setCanEdit] = useState(false);
  const [permReady, setPermReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [permissionSummary, setPermissionSummary] = useState<{
    masterName: string;
    accessDesignate: string;
    accessOrg: string;
    accessLevel: string;
    editDesignate: string;
    editLevel: string;
  } | null>(null);
  
  const dragItem = useRef<number | null>(null);
  const dragOverItem = useRef<number | null>(null);

  const BUILDER_MENU_PATH = '/survey/delivery/admin/survey-builder';
  const editAllowed = permReady && canEdit;
  const isOngoing = surveyStatus === '진행중';
  const canSaveQuestions = editAllowed && !isOngoing;

  const requireEdit = () => {
    if (editAllowed) return true;
    alert('권한이 없습니다.');
    return false;
  };

  const requireSaveQuestions = () => {
    if (!requireEdit()) return false;
    if (isOngoing) {
      alert('진행 중에는 문항을 저장할 수 없습니다.\n게시 내리기 후 수정해 주세요.');
      return false;
    }
    return true;
  };
  
  useEffect(() => {
    // 🔥 카카오 주소 API 동적 인젝션
    if (typeof window !== 'undefined') {
      const scriptId = 'kakao-postcode-script';
      if (!document.getElementById(scriptId)) {
        const script = document.createElement('script');
        script.id = scriptId;
        script.src = '//t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
        script.async = true;
        document.head.appendChild(script);
      }
     
      const params = new URLSearchParams(window.location.search);
      const id = params.get('id');
      setSurveyId(id);
      setFromHistory(params.get('from') === 'history');

      // 편집 권한: 빌더 메뉴 path만 (active Master와 분리)
      const ts = Date.now();
      Promise.all([
        fetch('/api/survey/delivery?t=' + ts, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'GET_ADMIN_CONTEXT', menuPath: BUILDER_MENU_PATH }),
          cache: 'no-store',
        }),
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }),
      ])
        .then(async ([r, meRes]) => {
          if (!r.ok) {
            setCanEdit(false);
            setPermissionSummary(null);
          } else {
            const ctx = await r.json();
            setCanEdit(ctx?.canEdit === true);
            setPermissionSummary(ctx?.permissionSummary || null);
          }
          setCurrentUser(meRes.ok ? await meRes.json() : null);
          setPermReady(true);
        })
        .catch(() => {
          setCanEdit(false);
          setPermissionSummary(null);
          setCurrentUser(null);
          setPermReady(true);
        });
  
      // 🚀 [DB 연동] DB에서 해당 공고의 questions 컬럼을 즉시 읽어옵니다.
      if (id) {
        fetch('/api/survey/delivery')
          .then(res => res.json())
          .then(data => {
            const currentSurvey = data.find((s: any) => s.id === id);
            if (currentSurvey) {
              setSurveyStatus(String(currentSurvey.status || ''));
              setSurveyMeta({
                title: currentSurvey.title,
                code: currentSurvey.code,
                isAnonymous: !!currentSurvey.isAnonymous,
                target: currentSurvey.target,
                startDate: currentSurvey.startDate,
                endDate: currentSurvey.endDate,
                endTime: currentSurvey.endTime,
                deliveryType: currentSurvey.deliveryType,
              });
            }
            if (currentSurvey && currentSurvey.questions) {
              try {
                // DB에서 꺼낸 Json 데이터를 안전하게 파싱
                const parsed = typeof currentSurvey.questions === 'string' 
                  ? JSON.parse(currentSurvey.questions) 
                  : currentSurvey.questions;
                  
                // 💡 [안정화 가드] 파싱된 결과가 배열이 아닐 경우를 대비해 예외 처리 가드 장착
                const targetArray = Array.isArray(parsed) ? parsed : [];
                  
                const migratedData = targetArray.map((q: any) => ({
                  ...q,
                  allowAnalysis:
                    typeof q.allowAnalysis === 'boolean'
                      ? q.allowAnalysis
                      : defaultAllowAnalysis(q.type),
                  options: q.options?.map((opt: any) => 
                    typeof opt === 'string' 
                      ? { label: opt, imageUrl: '', referenceLink: '', goToSectionId: '', stockLimit: null } 
                      : { label: opt.label, imageUrl: opt.imageUrl || '', referenceLink: opt.referenceLink || '', goToSectionId: opt.goToSectionId || '', stockLimit: opt.stockLimit !== undefined ? opt.stockLimit : null }
                  )
                }));
                setQuestions(migratedData);
              } catch (e) {
                console.error("문항 파싱 오류:", e);
              }
            }
          });
      }
    }
  }, [pathname]);
  
  const handleSort = () => {
    if (dragItem.current === null || dragOverItem.current === null) return;
    const _questions = [...questions];
    const draggedItemContent = _questions.splice(dragItem.current, 1)[0];
    _questions.splice(dragOverItem.current, 0, draggedItemContent);
    dragItem.current = null;
    dragOverItem.current = null;
    setQuestions(orderApplied ? applyTitleOrderPrefixes(_questions) : _questions);
  };

  const toggleOrderBatch = () => {
    if (!requireEdit()) return;
    if (orderApplied) {
      setQuestions((prev) => clearTitleOrderPrefixes(prev));
      setOrderApplied(false);
    } else {
      setQuestions((prev) => applyTitleOrderPrefixes(prev));
      setOrderApplied(true);
    }
  };
  
  const openPostcodeEngine = (qId: string) => {
    if (typeof window !== 'undefined' && (window as any).daum?.Postcode) {
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          setQuestions(prev => prev.map(q => q.id === qId ? {
            ...q,
            zipCode: data.zonecode,
            roadAddress: data.roadAddress || data.address
          } : q));
        }
      }).open();
    } else {
      alert('주소 검색 엔진이 아직 로드 중입니다. 잠시 후 다시 시도해 주세요.');
    }
  };
  
  // 🚀 [DB 연동 완료]: QuotaExceededError 완전 해방! PostgreSQL 직접 저장 로직
  const handleSaveSurvey = async () => {
    if (!requireSaveQuestions()) return;
    if (questions.length === 0) return alert('최소 1개 이상의 문항을 추가해주세요.');
    if (!surveyId) return alert('공고 ID가 유효하지 않습니다. 현황판에서 다시 진입해주세요.');
     
    // 💡 [용량 과부하 사전 방어] 이미지/파일 바이너리가 과도하게 커서 네트워크 페이로드가 터지는 현상 제어
    try {
      const serializedLength = JSON.stringify(questions).length;
      if (serializedLength > 4500000) { // 안전선 기준 약 4.5MB 제한
        return alert('❌ 첨부된 문항 이미지 또는 양식 파일의 전체 용량이 너무 큽니다.\n이미지 해상도를 낮추거나 파일 용량을 압축하여 등록해주세요.');
      }
    } catch (sizeError) {
      console.error("용량 체크 프로세스 에러:", sizeError);
    }
     
    try {
      // 1. 기존 메타 정보를 보호하기 위해 DB에서 현재 공고 상태를 먼저 가져옴
      const getRes = await fetch('/api/survey/delivery');
      const surveys = await getRes.json();
      const currentSurvey = surveys.find((s: any) => s.id === surveyId);
       
      if (!currentSurvey) return alert('해당 공고를 찾을 수 없습니다.');
      setSurveyStatus(String(currentSurvey.status || ''));
      if (currentSurvey.status === '진행중') {
        alert('진행 중에는 문항을 저장할 수 없습니다.\n게시 내리기 후 수정해 주세요.');
        return;
      }
       
      // 2. 기존 공고 정보에 생성된 questions 배열을 병합하여 API로 전송 (대용량 허용)
      const payload = { ...currentSurvey, questions: questions, menuPath: '/survey/delivery/admin/survey-builder' };
       
      const res = await fetch('/api/survey/delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
       
      if (res.ok) {
        alert('✅ 배달 신청 양식 문항이 DB에 성공적으로 저장되었습니다!');
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`❌ 저장 실패: ${err.error || '편집 권한이 없거나 서버 오류입니다.'}`);
      }
    } catch (error) {
      alert('❌ 네트워크 오류가 발생했습니다.');
    }
  };
  
  const addQuestion = (type: QuestionType) => {
    let defaultTitle = '';
    if (type === 'TEXT_SHORT') defaultTitle = '수령인 성명을 입력해 주세요.';
    if (type === 'TEXT_LONG') defaultTitle = '배송 시 특이사항이나 메모를 기재해 주세요.';
    if (type === 'SEARCH_ADDRESS') defaultTitle = '물품을 수령할 상세 배송지를 입력해 주세요.';
    if (type === 'CALENDAR') defaultTitle = '희망하시는 배송 요청일을 선택해 주세요.';
    if (type === 'SECTION') defaultTitle = '배송 관련 새로운 단락';
     
    setQuestions(prev => [...prev, { 
      id: `Q_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`, type, title: defaultTitle, isRequired: type !== 'SECTION',
      allowAnalysis: type === 'SECTION' ? false : defaultAllowAnalysis(type),
      options: type.includes('CHOICE') ? [{ label: '옵션 1', imageUrl: '', referenceLink: '', goToSectionId: '', stockLimit: null }] : undefined, 
      scaleMax: type === 'SCALE' ? 5 : undefined,
      questionImageUrl: '',
      dummyDateValue: type === 'CALENDAR' ? getKSTDateString() : undefined,
      zipCode: type === 'SEARCH_ADDRESS' ? '' : undefined,
      roadAddress: type === 'SEARCH_ADDRESS' ? '' : undefined,
      detailAddress: type === 'SEARCH_ADDRESS' ? '' : undefined,
      description: '', referenceLink: '', goToSectionId: ''
    }]);
  };
  
  const updateQuestion = (id: string, field: keyof Question, value: any) => {
    setQuestions(prev => prev.map(q => {
      if (q.id !== id) return q;

      // 🚀 문항 타입 변경 시 이전 타입 잔여 필드 정리 (일반 빌더와 동일)
      if (field === 'type') {
        const newType = value as QuestionType;
        return {
          ...q,
          type: newType,
          allowAnalysis: newType === 'SECTION' ? false : defaultAllowAnalysis(newType),
          options: newType.includes('CHOICE')
            ? [{ label: '옵션 1', imageUrl: '', referenceLink: '', goToSectionId: '', stockLimit: null }]
            : undefined,
          scaleMax: newType === 'SCALE' ? 5 : undefined,
          dummyDateValue: newType === 'CALENDAR' ? getKSTDateString() : undefined,
          zipCode: newType === 'SEARCH_ADDRESS' ? '' : undefined,
          roadAddress: newType === 'SEARCH_ADDRESS' ? '' : undefined,
          detailAddress: newType === 'SEARCH_ADDRESS' ? '' : undefined,
          templateFileName: undefined,
          templateFileData: undefined,
          goToSectionId: q.goToSectionId || '',
        };
      }

      return { ...q, [field]: value };
    }));
  };
  
  const deleteQuestion = (id: string) => {
    setQuestions(prev => prev.filter(q => q.id !== id));
  };
  
  const copyQuestion = (q: Question) => {
    setQuestions(prev => {
      const copy = { ...q, id: `Q_${Date.now()}_${Math.random().toString(36).substr(2, 4)}` };
      const index = prev.findIndex(item => item.id === q.id);
      const next = [...prev];
      next.splice(index + 1, 0, copy);
      return next;
    });
  };
  
  const updateOption = (qId: string, optIndex: number, field: keyof SurveyOption, value: any) => {
    setQuestions(prev => prev.map(q => {
      if (q.id === qId && q.options) {
        const newOptions = [...q.options];
        newOptions[optIndex] = { ...newOptions[optIndex], [field]: value };
        return { ...q, options: newOptions };
      }
      return q;
    }));
  };
  
  const addOption = (qId: string) => {
    setQuestions(prev => prev.map(q => q.id === qId && q.options ? { ...q, options: [...q.options, { label: `옵션 ${q.options.length + 1}`, imageUrl: '', referenceLink: '', goToSectionId: '', stockLimit: null }] } : q));
  };
  
  const removeOption = (qId: string, optIndex: number) => {
    setQuestions(prev => prev.map(q => q.id === qId && q.options ? { ...q, options: q.options.filter((_, idx) => idx !== optIndex) } : q));
  };
  
  const handleQuestionImage = (qId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (evt) => updateQuestion(qId, 'questionImageUrl', evt.target?.result as string);
      reader.readAsDataURL(file);
    }
  };
  
  const handleOptionImage = (qId: string, optIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (evt) => updateOption(qId, optIndex, 'imageUrl', evt.target?.result as string);
      reader.readAsDataURL(file);
    }
  };
  
  const handleFileUpload = (qId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (evt) => {
        setQuestions(prev => prev.map(q => q.id === qId ? { 
          ...q, 
          templateFileName: file.name, 
          templateFileData: evt.target?.result as string 
        } : q));
      };
      reader.readAsDataURL(file);
    }
  };
     
  const formatDeliveryDate = (dateStr: string) =>
    formatKSTCalendarLabel(dateStr, '날짜를 지정해 주세요.');
     
  const availableSections = questions.filter(q => q.type === 'SECTION');

  const questionNoById: Record<string, number> = {};
  {
    let n = 1;
    questions.forEach((q) => {
      if (q.type !== 'SECTION') questionNoById[q.id] = n++;
    });
  }
  
  return (
    <div className="min-h-screen bg-slate-100 font-sans text-slate-900 pb-32 animate-fade-in relative text-[11px]">
      <div className="sticky top-0 z-50 bg-white border-b border-slate-200 px-8 py-4 shadow-sm">
        <div className="flex justify-between items-center gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="min-w-0">
              <h1 className="text-lg font-medium text-slate-800">🛠️ 배달 신청 문항 생성기 (Delivery Builder)</h1>
              <p className="text-[10px] text-slate-400 font-medium mt-0.5">물품 배송에 특화된 서식 인프라 필드 및 사은품 옵션을 캔버스에 결합합니다.</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {permReady && !editAllowed && (
              <span className="px-3 py-1.5 bg-amber-50 border border-amber-200 text-amber-700 rounded-lg text-[10px] font-medium whitespace-nowrap">
                🔒 편집 제한
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                try {
                  downloadSurveyQuestionnaireOriginalExcel({
                    meta: surveyMeta || {},
                    questions,
                    // 기존 보관함 조사원문 양식(게시명·익명여부) 유지
                    variant: 'general',
                  });
                } catch (e: any) {
                  if (e?.message === 'EMPTY_QUESTIONS') {
                    alert('저장·로드된 조사 문항이 없습니다.');
                    return;
                  }
                  alert('조사원문 엑셀 다운로드에 실패했습니다.');
                }
              }}
              title="질문·선택지·유형 등 조사지 원문 엑셀"
              className="px-4 py-2.5 rounded-xl text-xs font-medium transition-all bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-600 hover:text-white"
            >
              조사원문 Excel 다운로드
            </button>
            <button
              type="button"
              onClick={() => {
                if (!requireEdit()) return;
                if (confirm('모든 문항을 지우시겠습니까?')) {
                  setQuestions([]);
                  setOrderApplied(false);
                }
              }}
              className={`px-4 py-2.5 rounded-xl text-xs font-medium transition-all ${
                editAllowed
                  ? 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed opacity-60'
              }`}
            >
              질문지초기화
            </button>
            <button
              type="button"
              onClick={toggleOrderBatch}
              className={`px-4 py-2.5 rounded-xl text-xs font-medium transition-all ${
                !editAllowed
                  ? 'bg-slate-200 text-slate-400 cursor-not-allowed opacity-60'
                  : orderApplied
                  ? 'bg-amber-500 text-white hover:bg-amber-600 shadow-sm'
                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
              title={orderApplied ? '제목에 부여된 순번(1. 2. …)을 제거합니다' : '보이는 순번을 제목 앞자리에 고정 문구로 넣습니다'}
            >
              {orderApplied ? '질문순서부여 취소' : '질문순서일괄부여'}
            </button>
            <button
              type="button"
              onClick={handleSaveSurvey}
              disabled={!canSaveQuestions}
              title={isOngoing ? '게시 내리기 후 수정 가능' : undefined}
              className={`px-6 py-2.5 rounded-xl text-[11px] font-medium shadow-lg transition-all ${
                canSaveQuestions
                  ? 'bg-teal-600 text-white hover:bg-teal-700'
                  : 'bg-slate-300 text-slate-500 cursor-not-allowed opacity-60'
              }`}
            >
              {isOngoing ? '게시중(수정 불가)' : '💾 배달 양식 문항 저장'}
            </button>
            <Link
              href={fromHistory ? '/survey/delivery/admin/history' : '/survey/delivery/admin/active-surveys'}
              className="px-3 py-2.5 bg-slate-100 rounded-xl hover:bg-slate-200 transition-colors font-medium text-[11px] text-slate-600 shrink-0 whitespace-nowrap"
            >
              {fromHistory ? '⬅️ 보관함으로 돌아가기' : '⬅️ 현황판으로 돌아가기'}
            </Link>
          </div>
        </div>
        {permissionSummary && isSystemLv1User(currentUser) && (
          <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-slate-100">
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-blue-50 border-blue-200 text-blue-700 shadow-sm">
              <span>👑 Master 책임자:</span>
              <span>{permissionSummary.masterName}</span>
            </div>
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-purple-50 border-purple-200 text-purple-700 shadow-sm">
              <span>👁️ Access:</span>
              <span>{permissionSummary.accessDesignate}</span>
              <span className="opacity-50">|</span>
              <span className="truncate max-w-[160px]">Org: {permissionSummary.accessOrg}</span>
              <span className="opacity-50">|</span>
              <span>Level: {permissionSummary.accessLevel}</span>
            </div>
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-emerald-50 border-emerald-200 text-emerald-700 shadow-sm">
              <span>✍️ Edit:</span>
              <span>{permissionSummary.editDesignate}</span>
              <span className="opacity-50">|</span>
              <span>Level: {permissionSummary.editLevel}</span>
            </div>
          </div>
        )}
      </div>

      <div className="max-w-[800px] mx-auto mt-8 space-y-6">
        {questions.map((q, index) => (
          <div key={q.id} draggable onDragStart={() => (dragItem.current = index)} onDragEnter={() => (dragOverItem.current = index)} onDragEnd={handleSort} onDragOver={(e) => e.preventDefault()}
               className={`bg-white p-6 rounded-3xl border shadow-sm relative group focus-within:ring-2 focus-within:ring-teal-500 transition-all ${q.type === 'SECTION' ? 'border-l-8 border-l-teal-600 border-slate-200 bg-teal-50/10' : 'border-slate-200'}`}>
            
            {/* 🚀 드래그 핸들 */}
            <div className="absolute top-1.5 left-1/2 -translate-x-1/2 cursor-grab text-slate-300 hover:text-teal-500 font-medium select-none opacity-0 group-hover:opacity-100 transition-opacity text-xs tracking-widest">
              ⠿ Drag & Drop Move ⠿
            </div>
            
            <div className="flex flex-wrap md:flex-nowrap justify-between items-start gap-4 mb-4 mt-2">
              <div className="flex-1 flex gap-3 w-full">
                <span className={`text-lg font-medium mt-1 ${q.type === 'SECTION' ? 'text-teal-600' : 'text-slate-300'}`}>
                  {q.type === 'SECTION' ? '🔖' : `${questionNoById[q.id]}.`}
                </span>
                <div className="w-full flex flex-col gap-1">
                  <input 
                    type="text" 
                    value={q.title}
                    onChange={(e) => updateQuestion(q.id, 'title', e.target.value)}
                    className={`w-full bg-slate-50 p-3.5 rounded-xl border border-transparent focus:border-teal-300 focus:bg-white outline-none font-medium ${q.type === 'SECTION' ? 'text-sm text-teal-700 bg-teal-50/50' : 'text-[13px]'}`}
                    placeholder={q.type === 'SECTION' ? "배송 관련 단락 제목을 명시하세요" : "신청자에게 보여질 문항 가이드 타이틀을 입력하세요"}
                  />
                  {!['SECTION', 'SCALE', 'FILE', 'SEARCH_ADDRESS', 'CALENDAR'].includes(q.type) && (
                    <div className="mt-1">
                      <div className="flex items-center gap-3">
                        <label className="cursor-pointer px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg text-[10px] font-medium text-slate-500 transition-colors">
                          {q.questionImageUrl ? '📷 이미지 변경' : '📷 이미지 추가'}
                          <input type="file" className="hidden" accept="image/*" onChange={(e) => handleQuestionImage(q.id, e)} />
                        </label>
                        {q.questionImageUrl && (
                          <button onClick={() => updateQuestion(q.id, 'questionImageUrl', '')} className="text-[10px] text-red-400 font-medium hover:underline">
                            이미지 삭제
                          </button>
                        )}
                      </div>
                      {q.questionImageUrl && (
                        <img src={q.questionImageUrl} alt="Question" className="mt-2 max-h-40 rounded-xl border border-slate-200 object-contain" />
                      )}
                    </div>
                  )}
                </div>
              </div>
              <select 
                value={q.type}
                onChange={(e) => updateQuestion(q.id, 'type', e.target.value as QuestionType)}
                className="w-full md:w-48 p-3.5 bg-white border border-slate-200 rounded-xl text-[11px] font-medium text-slate-600 outline-none focus:border-teal-500 cursor-pointer shadow-sm"
              >
                <option value="CHOICE_SINGLE">⭕ 단일 선택 (사은품 등)</option>
                <option value="CHOICE_MULTI">☑️ 다중 선택 (복수선택)</option>
                <option value="TEXT_SHORT">✏️ 단답형 (이름/연락처)</option>
                <option value="TEXT_LONG">📝 장문형 (기타 특이사항)</option>
                <option value="SEARCH_ADDRESS">📍 검색형 상세배송지 (우편번호)</option>
                <option value="CALENDAR">📅 배송요청일 (달력)</option>
                <option value="SCALE">⭐ 만족도 평가</option>
                <option value="FILE">📂 서식/도서대장 파일첨부</option>
                <option value="SECTION">🔖 배송 섹션 분할 단락</option>
              </select>
            </div>
  
            <div className="pl-8 pt-2">
              {q.type !== 'SECTION' && (
                <label className="mb-4 inline-flex items-center gap-2.5 cursor-pointer select-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 hover:bg-slate-100 transition-colors">
                  <input
                    type="checkbox"
                    checked={!!q.allowAnalysis}
                    onChange={(e) => updateQuestion(q.id, 'allowAnalysis', e.target.checked)}
                    className="w-4 h-4 accent-teal-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-medium text-slate-700">분석 허용</span>
                  <span className="text-[10px] font-medium text-slate-400">
                    (결과 분석 다운로드에 포함 · 주소·이름 등은 해제 권장)
                  </span>
                </label>
              )}
              {/* 🚀 모든 문항 타입(섹션 제외)에 부가설명/외부링크 동일 적용 */}
              {q.type !== 'SECTION' && (
                <div className="mb-6 space-y-3 p-4 bg-teal-50/50 border border-teal-100 rounded-xl">
                  <div>
                    <label className="text-[10px] font-medium text-teal-800 mb-1 block">💡 배송 가이드라인 / 안내 사항 (선택)</label>
                    <textarea
                      value={q.description || ''}
                      onChange={(e) => updateQuestion(q.id, 'description', e.target.value)}
                      className="w-full p-2.5 border border-teal-200 rounded-lg text-xs font-medium outline-none focus:border-teal-400 min-h-[60px]"
                      placeholder="신청자에게 안내할 상세 배송 정책이나 유의사항을 기재해주세요."
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium text-teal-800 mb-1 block">🔗 외부 참조 링크 URL (사은품 이미지 등)</label>
                    <input
                      type="text"
                      value={q.referenceLink || ''}
                      onChange={(e) => updateQuestion(q.id, 'referenceLink', e.target.value)}
                      className="w-full p-2.5 border border-teal-200 rounded-lg text-xs font-medium outline-none focus:border-teal-400 mb-2"
                      placeholder="https://... (카탈로그, 디자인 시안 등 외부 URL 입력)"
                    />
                    {q.referenceLink && (
                      <div className="flex items-center gap-2 p-2.5 bg-white border border-slate-200 rounded-lg shadow-sm w-fit">
                        <span className="text-[10px] font-medium text-slate-500">사용자 화면 노출 미리보기:</span>
                        <a href={q.referenceLink} target="_blank" rel="noopener noreferrer" className="px-3 py-1 bg-blue-50 text-blue-600 rounded text-[10px] font-medium hover:bg-blue-100 transition-colors border border-blue-200">
                          🔗 첨부된 참조 링크 열기
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}
     
              {(q.type === 'CHOICE_SINGLE' || q.type === 'CHOICE_MULTI') && (
                <div className="space-y-3">
                  {q.options?.map((opt, oIdx) => (
                    <div key={oIdx} className="flex flex-col gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl group/opt">
                      <div className="flex items-center gap-3">
                        <span className="text-slate-300 text-lg">{q.type === 'CHOICE_SINGLE' ? '○' : '□'}</span>
                        <input type="text" value={opt.label} onChange={(e) => updateOption(q.id, oIdx, 'label', e.target.value)} className="flex-1 border-b border-transparent hover:border-slate-200 focus:border-teal-500 outline-none py-1.5 text-xs text-slate-700 font-medium transition-all bg-transparent" />
                        
                        <input type="text" value={opt.referenceLink || ''} onChange={(e) => updateOption(q.id, oIdx, 'referenceLink', e.target.value)} className="w-40 px-2 py-1 bg-white border border-slate-200 rounded text-[10px] font-medium outline-none" placeholder="🔗 외부링크 URL" />
     
                        {/* 🚀 [신규 연동]: 사은품/물품 옵션별 재고 수량 지정 인프라 필드 추가 */}
                        <div className="flex items-center gap-1 shrink-0 ml-1">
                          <span className="text-[10px] font-medium text-pink-500">📦 재고:</span>
                          <input 
                            type="number" 
                            value={opt.stockLimit !== undefined && opt.stockLimit !== null ? opt.stockLimit : ''} 
                            onChange={(e) => updateOption(q.id, oIdx, 'stockLimit', e.target.value ? Number(e.target.value) : null)} 
                            className="w-16 px-2 py-1 bg-white border border-pink-200 rounded text-[10px] font-medium outline-none focus:border-pink-500 text-pink-600 placeholder:text-pink-200" 
                            placeholder="무제한" 
                            min="0"
                          />
                        </div>

                        <label className="cursor-pointer flex items-center justify-center px-3 py-1.5 border border-slate-300 rounded hover:border-teal-400 bg-white text-[10px] font-medium text-slate-600 shrink-0 transition-colors">
                          {opt.imageUrl ? '이미지 변경' : '이미지 추가'}
                          <input type="file" className="hidden" accept="image/*" onChange={(e) => handleOptionImage(q.id, oIdx, e)} />
                        </label>
                        {opt.imageUrl && <button onClick={() => updateOption(q.id, oIdx, 'imageUrl', '')} className="text-[10px] text-red-400 font-medium shrink-0">삭제</button>}
                        {q.options!.length > 1 && <button onClick={() => removeOption(q.id, oIdx)} className="text-slate-300 hover:text-red-500 px-2 transition-opacity font-medium">✕</button>}
                      </div>
     
                      {opt.imageUrl && <div className="ml-8 mt-1 relative w-fit"><img src={opt.imageUrl} className="h-16 rounded border object-cover" /></div>}
     
                      {/* 🚀 옵션별 섹션 이동 분기 추가 */}
                      {availableSections.length > 0 && (
                        <div className="ml-8 flex items-center gap-2 border-t border-slate-200/60 pt-2 mt-1">
                          <span className="text-[10px] text-slate-400 font-medium">↳ 이 타겟 선택 시:</span>
                          <select value={opt.goToSectionId || ''} onChange={(e) => updateOption(q.id, oIdx, 'goToSectionId', e.target.value)} className="p-1 border bg-white rounded text-[10px] outline-none text-indigo-600 font-medium">
                            <option value="">다음 문항으로 계속 진행 (기본)</option>
                            <option value="SUBMIT">🏁 이대로 배송지 제출 및 종료</option>
                            {availableSections.map(s => <option key={s.id} value={s.id}>➔ 섹션: {s.title || '제목 없음'} (으)로 점프</option>)}
                          </select>
                        </div>
                      )}
                    </div>
                  ))}
                  <div className="flex items-center gap-3 pt-2">
                    <button onClick={() => addOption(q.id)} className="text-[11px] font-medium text-blue-500 hover:underline px-2 py-1 hover:bg-blue-50 rounded transition-all">배송 옵션 추가하기</button>
                  </div>
                </div>
              )}
  
              {(q.type === 'TEXT_SHORT' || q.type === 'TEXT_LONG') && (
                <div className={`border-b-2 border-dashed border-slate-200 text-slate-400 text-xs py-2 font-medium w-1/2 ${q.type === 'TEXT_LONG' ? 'w-full pb-6' : ''}`}>
                  {q.type === 'TEXT_SHORT' ? '단답형 기재란' : '장문형 세부 기재란'}
                </div>
              )}
     
              {q.type === 'SEARCH_ADDRESS' && (
                <div className="space-y-2.5 max-w-xl bg-slate-50 p-5 border border-slate-200 rounded-2xl animate-fade-in">
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-xl px-3 py-1.5 shadow-sm">
                      <span className="font-medium text-slate-500 text-[10px] whitespace-nowrap">우편번호</span>
                      <input type="text" value={q.zipCode || ''} placeholder="자동 조회" className="w-20 text-center font-medium text-teal-600 text-xs outline-none bg-transparent" readOnly />
                    </div>
                    <button type="button" onClick={() => openPostcodeEngine(q.id)} className="px-4 py-2 bg-slate-900 text-white rounded-xl text-[10px] font-medium hover:bg-slate-800 shadow-md transition-all active:scale-95">
                      🔍 주소지 검색
                    </button>
                  </div>
                  <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-xl px-3 py-2 shadow-sm">
                    <span className="font-medium text-slate-400 text-[10px] whitespace-nowrap">기본주소</span>
                    <input type="text" value={q.roadAddress || ''} placeholder="주소지 검색 버튼을 클릭하여 입력하세요" className="w-full text-xs font-medium text-slate-700 outline-none bg-transparent" readOnly />
                  </div>
                  <div className="flex items-center gap-2 bg-white border border-teal-400 rounded-xl px-3 py-2 shadow-sm focus-within:ring-2 focus-within:ring-teal-200 transition-all">
                    <span className="font-medium text-teal-600 whitespace-nowrap text-[10px]">상세주소</span>
                    <input type="text" value={q.detailAddress || ''} onChange={(e) => updateQuestion(q.id, 'detailAddress', e.target.value)} placeholder="동, 호수 및 상세 건물명 입력란" className="w-full text-xs font-medium text-slate-800 outline-none bg-transparent" />
                  </div>
                </div>
              )}
     
              {q.type === 'CALENDAR' && (
                <div className="space-y-3 bg-slate-50 p-4 border border-slate-200 rounded-2xl max-w-md animate-fade-in">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-medium text-slate-600">날짜 지정:</span>
                    <input type="date" value={q.dummyDateValue || ''} onChange={(e) => updateQuestion(q.id, 'dummyDateValue', e.target.value)} className="p-2 border border-slate-300 rounded-xl bg-white text-xs font-medium outline-none focus:border-teal-500 text-slate-700" />
                  </div>
                  <div className="p-2.5 bg-white border border-teal-100 rounded-xl flex items-center gap-2">
                    <span className="text-teal-500 font-medium text-xs">🎯</span>
                    <div className="text-[11px] font-medium text-slate-800">
                      실제 임직원단 표출 규격: <span className="text-teal-600 underline font-extrabold">{formatDeliveryDate(q.dummyDateValue || '')}</span>
                    </div>
                  </div>
                </div>
              )}
  
              {q.type === 'SCALE' && (
                <div className="flex items-center gap-4 bg-slate-50 p-4 rounded-xl w-fit border border-slate-100">
                  <span className="text-xs font-medium text-slate-500">1점부터</span>
                  <select value={q.scaleMax} onChange={(e) => updateQuestion(q.id, 'scaleMax', Number(e.target.value))} className="p-2 border border-slate-200 rounded-lg text-xs font-medium outline-none bg-white shadow-sm cursor-pointer">
                    {[3, 5, 7, 10].map(n => <option key={n} value={n}>{n}점</option>)}
                  </select>
                  <span className="text-xs font-medium text-slate-500">까지의 범위 지정</span>
                </div>
              )}
              
              {/* 🚀 파일 삭제 버그 픽스 로직 */}
              {q.type === 'FILE' && (
                <div className="mt-2 p-5 border-2 border-dashed border-teal-200 rounded-2xl flex flex-col items-start gap-3 bg-teal-50/50">
                  <div className="flex items-center gap-2"><span className="text-xl">📥</span><div><p className="text-[11px] font-medium text-teal-800">배달 관련 빈 서식 파일 양식 첨부 (선택사항)</p><p className="text-[9px] text-slate-500 font-medium mt-0.5">신청자가 기재 후 다시 동봉해야 할 안내서 양식이 있다면 등록해주세요.</p></div></div>
                  {q.templateFileName ? (
                     <div className="flex items-center gap-3 bg-white px-4 py-2 border border-teal-100 rounded-xl shadow-sm w-full max-w-md">
                        <span className="text-lg">📄</span><span className="flex-1 text-[11px] font-medium text-slate-700 truncate">{q.templateFileName}</span>
                        <button type="button" onClick={() => {
                          if (q.templateFileData) {
                            fetch(q.templateFileData).then(r => r.blob()).then(blob => saveAs(blob, q.templateFileName!));
                          }
                        }} className="text-[10px] bg-slate-100 px-2 py-1 rounded font-medium hover:bg-slate-200 text-slate-600">다운로드 테스트</button>
                        <button onClick={() => setQuestions(prev => prev.map(item => item.id === q.id ? { ...item, templateFileName: undefined, templateFileData: undefined } : item))} className="text-red-400 hover:text-red-600 font-medium text-lg ml-1">✕</button>
                     </div>
                  ) : (
                    <label className="px-4 py-2 bg-white border border-teal-200 text-teal-600 rounded-xl text-[10px] font-medium hover:bg-teal-50 shadow-sm transition-all cursor-pointer">
                      안내 양식 파일 찾아보기
                      <input type="file" className="hidden" onChange={(e) => handleFileUpload(q.id, e)} accept=".hwp,.pdf,.doc,.docx,.xls,.xlsx" />
                    </label>
                  )}
                </div>
              )}
     
              {/* 🚀 모든 문항/섹션 하단 다음 이동 경로 제어 */}
              {availableSections.length > 0 && (
                 <div className={`mt-4 pt-3 border-t ${q.type === 'SECTION' ? 'border-teal-200/50' : 'border-slate-200/60'}`}>
                    <label className={`text-[10px] font-medium flex items-center gap-1 ${q.type === 'SECTION' ? 'text-teal-800' : 'text-slate-500'}`}>↳ 이 {q.type === 'SECTION' ? '섹션' : '항목'} 응답 후 다음 이동 경로:</label>
                    <select value={q.goToSectionId || ''} onChange={(e) => updateQuestion(q.id, 'goToSectionId', e.target.value)} className={`w-full mt-2 p-2.5 rounded-lg border text-[11px] font-medium outline-none text-teal-700 transition-colors ${q.type === 'SECTION' ? 'border-teal-200 bg-white' : 'border-slate-200 bg-slate-50 focus:bg-white focus:border-teal-400'}`}>
                      <option value="">순서대로 다음 항목 진행 (기본)</option>
                      <option value="SUBMIT">🏁 설문 제출하기 (여기서 즉시 종료)</option>
                      {availableSections.filter(s => s.id !== q.id).map(s => <option key={s.id} value={s.id}>➔ 다음 섹션 점프: {s.title || '제목 없는 섹션'}</option>)}
                    </select>
                 </div>
              )}
            </div>
  
            <div className="mt-8 pt-4 border-t border-slate-100 flex justify-end items-center gap-4">
              <button onClick={() => copyQuestion(q)} className="px-3 py-1.5 rounded-lg text-[10px] font-medium text-slate-500 hover:bg-slate-100 transition-colors">📄 문항 복사</button>
              <button onClick={() => deleteQuestion(q.id)} className="px-3 py-1.5 rounded-lg text-[10px] font-medium text-red-400 hover:bg-red-50 transition-colors">🗑️ 삭제</button>
              {q.type !== 'SECTION' && (
                <>
                  <div className="w-px h-6 bg-slate-200 mx-2"></div>
                  <label className="flex items-center gap-3 cursor-pointer select-none">
                    <span className={`text-[11px] font-medium uppercase ${q.isRequired ? 'text-teal-600' : 'text-slate-400'}`}>필수 기입 사항</span>
                    <input type="checkbox" checked={q.isRequired} onChange={(e) => updateQuestion(q.id, 'isRequired', e.target.checked)} className="w-10 h-5 bg-slate-200 rounded-full appearance-none relative cursor-pointer before:absolute before:w-4 before:h-4 before:top-0.5 before:left-0.5 before:bg-white before:rounded-full before:shadow-md before:transition-all checked:bg-teal-600 checked:before:translate-x-5" />
                  </label>
                </>
              )}
            </div>
          </div>
        ))}
  
        {questions.length === 0 && (
          <div className="py-24 text-center border-2 border-dashed border-slate-200 rounded-[2.5rem] bg-white/50 flex flex-col items-center justify-center">
            <div className="text-5xl mb-4 opacity-50">✨</div>
            <h3 className="text-lg font-medium text-slate-800">추가된 배달 배송지 정보 문항이 없습니다.</h3>
            <p className="text-xs font-medium text-slate-400 mt-2">하단의 다크 패널 툴바 버튼들을 조합하여 폼 설계를 시작하세요.</p>
          </div>
        )}
      </div>
  
      <div className="fixed bottom-8 left-1/2 -translate-x-1/2 bg-slate-900 p-2.5 rounded-3xl shadow-[0_20px_50px_rgba(0,0,0,0.3)] flex gap-1 border border-slate-700 z-50">
        <button onClick={() => addQuestion('CHOICE_SINGLE')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">⭕</span> 단일선택</button>
        <button onClick={() => addQuestion('CHOICE_MULTI')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">☑️</span> 다중선택</button>
        <div className="w-px bg-slate-700 mx-1 my-2"></div>
        <button onClick={() => addQuestion('TEXT_SHORT')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">✏️</span> 단답형</button>
        <button onClick={() => addQuestion('TEXT_LONG')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">📝</span> 장문형</button>
        <div className="w-px bg-slate-700 mx-1 my-2"></div>
        <button onClick={() => addQuestion('SEARCH_ADDRESS')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-teal-300 hover:text-white hover:bg-teal-900/40 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">📍</span> 검색형 주소</button>
        <button onClick={() => addQuestion('CALENDAR')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-amber-300 hover:text-white hover:bg-amber-900/40 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">📅</span> 배송요청일</button>
        <div className="w-px bg-slate-700 mx-1 my-2"></div>
        <button onClick={() => addQuestion('SCALE')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">⭐</span> 만족도</button>
        <button onClick={() => addQuestion('FILE')} className="px-4 py-3 rounded-2xl text-[10px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-all flex flex-col items-center gap-1.5"><span className="text-xl">📂</span> 서식첨부</button>
        <div className="w-px bg-slate-700 mx-1 my-2"></div>
        <button onClick={() => addQuestion('SECTION')} className="px-4 py-2.5 rounded-xl text-[10px] font-medium text-emerald-400 bg-emerald-950/40 border border-emerald-900/50 hover:bg-emerald-900/60 hover:text-white transition-all flex flex-col items-center gap-1"><span className="text-xl">🔖</span> 섹션추가</button>
      </div>
    </div>
  );
}
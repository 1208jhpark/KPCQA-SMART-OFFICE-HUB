'use client';
  
import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { saveAs } from 'file-saver';
import { formatKSTDateTimeMinute, isPastKSTDeadline, getKSTDaysUntil } from '@/utils/dateUtils';
import {
  resolveBranchTarget,
  getVisibleQuestionsByBranch,
  buildSectionHistoryFromAnswers,
  getParentSectionId as getParentSectionIdShared,
} from '@/utils/surveyBranching';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import { normalizeGeneralResponsesPayload } from '@/utils/surveyGeneralResponses';
     
// 🚀 [UI 표준 지침] 전사 공통 Header 컴포넌트 분리 선언
const HeaderLight = ({ title, count, children }: { title: string, count: number, children?: React.ReactNode }) => (
  <div className="p-4 px-6 bg-gradient-to-r from-blue-700 to-indigo-800 border-b border-blue-800/60 flex flex-wrap items-center justify-between gap-4">
    <div className="flex items-center gap-2">
      <span className="text-sky-300 text-[10px] leading-none">●</span>
      <h2 className="text-sm font-medium text-white tracking-tight">{title}</h2>
      <span className="text-[11px] font-medium bg-white/15 text-blue-100 px-2.5 py-0.5 rounded-full border border-white/20">{count}건</span>
    </div>
    {children}
  </div>
);
  
export default function MySubmissionsModule() {  
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  
  const [surveys, setSurveys] = useState<any[]>([]);
  const [myResponses, setMyResponses] = useState<Record<string, any>>({}); 
  const [unitsList, setUnitsList] = useState<any[]>([]); 
  
  const [activeFullScreenSurvey, setActiveFullScreenSurvey] = useState<any | null>(null);
  const [viewSurveyHistory, setViewSurveyHistory] = useState<any | null>(null);
  const [formData, setFormData] = useState<Record<string, any>>({});
  // 🚀 [추가] 사용자가 거쳐온 섹션 히스토리 추적 스택 (이전 단계 복구용 및 분기 검증용)
  const [sectionHistory, setSectionHistory] = useState<(string | null)[]>([]);

  const getParentSectionId = (q: any, questions: any[]) => getParentSectionIdShared(q, questions);
  const [currentSectionId, setCurrentSectionId] = useState<string | null>(null);
  
  const [historyYear, setHistoryYear] = useState<string>('ALL');
  const [historyMonth, setHistoryMonth] = useState<string>('ALL');
  const [historyTitleQuery, setHistoryTitleQuery] = useState<string>('');
  const [eligiblePage, setEligiblePage] = useState<number>(1);
  const [historyPage, setHistoryPage] = useState<number>(1);
  const eligibleItemsPerPage = 5;
  const historyItemsPerPage = 10;
     
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [zoomedImage, setZoomedImage] = useState<string | null>(null);
     
  const [stockUsage, setStockUsage] = useState<Record<string, Record<string, number>>>({});


     
  useEffect(() => {
    if (typeof window !== 'undefined' && !document.getElementById('kakao-postcode-script')) {
      const script = document.createElement('script');
      script.id = 'kakao-postcode-script';
      script.src = '//t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
      script.async = true;
      document.head.appendChild(script);
    }
     
    const initializeData = async () => {
      try {
        const ts = Date.now();
        const [userRes, unitsRes, surveyRes] = await Promise.all([
          fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/admin/units?active=true&t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/survey/general?t=${ts}`, { cache: 'no-store' }),
        ]);
        
        const userData = userRes.ok ? await userRes.json() : null;
        const unitsData = unitsRes.ok ? await unitsRes.json() : [];
        setUnitsList(unitsData);
  
        if (userData) {
          const myUnit = unitsData.find((u: any) => u.id === userData.dept_id);
          userData.unit = myUnit || { unit_name: '소속없음' };
          setCurrentUser(userData);

          const surveyList = surveyRes.ok ? await surveyRes.json() : [];
          setSurveys(surveyList);
          const anonymousIds = new Set(
            surveyList.filter((s: any) => s.isAnonymous).map((s: any) => s.id)
          );
          
          // 🚀 1. 내 제출 내역 조회
          const respRes = await fetch('/api/survey/general', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'GET_RESPONSES' }),
            cache: 'no-store'
          }).catch(() => null);

          // 🚀 2. 전사 실제 안전 소진율 통계 조회 (GET_STATS 연동 완료)
          const statsRes = await fetch('/api/survey/general', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'GET_STATS' }),
            cache: 'no-store'
          }).catch(() => null);
          
          if (respRes && respRes.ok) {
            const dbPayload = await respRes.json();
            const { responses: dbResponses } = normalizeGeneralResponsesPayload(dbPayload);
            const nextMyRes: Record<string, any> = {};
            
            dbResponses.forEach((r: any) => {
              if (
                String(r.userEmail || '').trim().toLowerCase() ===
                String(userData.email || '').trim().toLowerCase()
              ) {
                nextMyRes[r.surveyId] = {
                  submittedAt: r.submittedAt ? formatKSTDateTimeMinute(r.submittedAt) : '-',
                  // 익명: 클라이언트에 답변 본문을 두지 않음 (열람·수정 차단)
                  answers: anonymousIds.has(r.surveyId) ? {} : (r.answers || {}),
                  isApproved: r.isApproved || false
                };
              }
            });
            setMyResponses(nextMyRes);
          } else {
            alert('⚠️ 나의 이전 제출 정보를 가져오지 못했습니다.');
          }

          if (statsRes && statsRes.ok) {
            const statsData = await statsRes.json();
            setStockUsage(statsData.stockUsage || {}); // 실시간 전사 품절 현황의 안전한 동기화 완료
          } else {
            alert('⚠️ 실시간 상품 재고 통계 현황을 동기화하지 못했습니다.');
          }
        } else if (surveyRes.ok) {
          setSurveys(await surveyRes.json());
        } else {
          setSurveys([]);
        }
  
      } catch (error) {
        console.error("Unified MySubmissions Engine Error:", error);
      } finally {
        setLoading(false);
      }
    };
    initializeData();
  }, []);
     
  const handleInputChange = (qId: string, value: any) => setFormData(prev => ({ ...prev, [qId]: value }));
  const handleCheckboxChange = (qId: string, optionLabel: string, checked: boolean) => {
    const currentAns = formData[qId] || [];
    let nextAns = [...currentAns];
    if (checked) nextAns.push(optionLabel); else nextAns = nextAns.filter((val: string) => val !== optionLabel);
    setFormData(prev => ({ ...prev, [qId]: nextAns }));
  };
  const handleUserFileUpload = (qId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (evt) => setFormData(prev => ({ ...prev, [qId]: { fileName: file.name, fileData: evt.target?.result as string } }));
      reader.readAsDataURL(file);
    }
  };
  const openPostcodeEngine = (qId: string) => {
    if (typeof window !== 'undefined' && (window as any).daum?.Postcode) {
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          setFormData(prev => ({ ...prev, [qId]: { ...(prev[qId] || {}), zipCode: data.zonecode, roadAddress: data.roadAddress || data.address } }));
        }
      }).open();
    } else alert('주소 검색 엔진이 아직 로드 중입니다.');
  };
  
  const checkHierarchy = (targetString: string, userDeptName: string) => {
    if (!targetString || targetString === '전사') return true;
    const targetDepts = targetString.split(',').map((t: string) => t.trim());
    if (!userDeptName) return false;
    if (targetDepts.includes(userDeptName)) return true;
     
    let currentId = unitsList.find(u => u.unit_name === userDeptName)?.id;
    while (currentId) {
      const unit = unitsList.find(u => u.id === currentId);
      if (unit && unit.parent_id) {
        const parentUnit = unitsList.find(u => u.id === unit.parent_id);
        if (parentUnit && targetDepts.includes(parentUnit.unit_name)) return true; 
        currentId = unit.parent_id;
      } else break;
    }
    return false;
  };
  
  const eligibleSurveys = useMemo(() => {
    return surveys.filter(s => {
      const myRes = myResponses[s.id];
      if (!myRes) return false;
      if (myRes.isApproved) return false; 
      
      // 💡 [수정] 오직 관리자가 '완료'나 '보관됨' 처리한 것만 제외 (시간 만료는 리스트에 남김)
      if (s.status === '완료' || s.status === '보관됨') return false;
      
      return currentUser?.roles?.includes('LV_1') || checkHierarchy(s.target, currentUser?.unit?.unit_name);
    }).sort((a, b) => new Date(b.postDate).getTime() - new Date(a.postDate).getTime());
  }, [surveys, currentUser, unitsList, myResponses]);
     
  const historyList = useMemo(() => {
    const toAt = (v: unknown) => {
      const t = new Date(String(v || '')).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    return surveys
      .filter((s) => {
        const myRes = myResponses[s.id];
        if (!myRes) return false;
        if (myRes.isApproved) return true;
        if (s.status === '진행중' || s.status === '게시중단' || s.status === '기간종료') return false;
        // 관리자가 명시적으로 마감(완료/보관됨) 처리한 것만 보관함으로 이동
        return s.status === '완료' || s.status === '보관됨';
      })
      .map((s) => ({
        ...s,
        submittedAt: myResponses[s.id].submittedAt,
        // 익명 설문은 본인에게도 답변 명세를 넘기지 않음
        myAnswers: s.isAnonymous ? {} : myResponses[s.id].answers,
        isApproved: myResponses[s.id].isApproved,
      }))
      // 최신 보관/마감 건이 맨 위 (NO도 큰 수 → 상단)
      .sort((a: any, b: any) => {
        const bt = toAt(b.updatedAt || b.endDate || b.postDate);
        const at = toAt(a.updatedAt || a.endDate || a.postDate);
        if (bt !== at) return bt - at;
        return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
      });
  }, [surveys, myResponses]);
     
  const availableYears = useMemo(() => {
    const years = historyList.map((s) => String(s.submittedAt || '').split('-')[0]).filter(Boolean);
    return Array.from(new Set(years)).sort((a, b) => Number(b) - Number(a));
  }, [historyList]);
  const availableMonths = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];

  const filteredHistory = useMemo(() => {
    const q = historyTitleQuery.trim().toLowerCase();
    return historyList.filter((survey) => {
      const submitted = String(survey.submittedAt || '');
      const [y = '', m = ''] = submitted.split('-');
      const yearMatch = historyYear === 'ALL' || y === historyYear;
      const monthMatch = historyMonth === 'ALL' || m === historyMonth;
      const titleMatch = !q || String(survey.title || '').toLowerCase().includes(q);
      return yearMatch && monthMatch && titleMatch;
    });
  }, [historyList, historyYear, historyMonth, historyTitleQuery]);

  const paginatedEligible = useMemo(
    () => eligibleSurveys.slice((eligiblePage - 1) * eligibleItemsPerPage, eligiblePage * eligibleItemsPerPage),
    [eligibleSurveys, eligiblePage]
  );
  const paginatedHistory = useMemo(
    () => filteredHistory.slice((historyPage - 1) * historyItemsPerPage, historyPage * historyItemsPerPage),
    [filteredHistory, historyPage]
  );

  const totalEligiblePages = Math.max(1, Math.ceil(eligibleSurveys.length / eligibleItemsPerPage));
  const totalHistoryPages = Math.max(1, Math.ceil(filteredHistory.length / historyItemsPerPage));

  useEffect(() => {
    setHistoryPage(1);
  }, [historyYear, historyMonth, historyTitleQuery]);

  useEffect(() => {
    if (historyPage > totalHistoryPages) setHistoryPage(totalHistoryPages);
  }, [historyPage, totalHistoryPages]);

  useEffect(() => {
    if (eligiblePage > totalEligiblePages) setEligiblePage(totalEligiblePages);
  }, [eligiblePage, totalEligiblePages]);

  const handleOpenSurvey = (survey: any, isEditMode: boolean) => {
    // 익명: 제출 후 본인에게도 답변 수정·열람 불가
    if (survey.isAnonymous && myResponses[survey.id]) {
      return alert('🔒 본 설문조사는 익명 보안 서식입니다. 제출 완료 후 답변 열람·수정이 불가능합니다.');
    }
    
    let initialAnswers: Record<string, any> = {};

    if (isEditMode) {
      initialAnswers = myResponses[survey.id]?.answers || {};
    } else {
      const safeEmail = currentUser?.email || 'unknown_user';
      const draftKey = `survey_draft_${survey.id}_${safeEmail}`;
      const draftRaw = localStorage.getItem(draftKey);
      
      if (draftRaw) {
        try {
          const parsed = JSON.parse(draftRaw);
          const answers = (parsed && typeof parsed === 'object' && 'answers' in parsed) ? parsed.answers : parsed;
          
          if (confirm('💾 이전에 작성 중이던 임시 저장 내역이 있습니다.\n이어서 작성하시겠습니까?')) {
            initialAnswers = answers || {};
          } else {
            localStorage.removeItem(draftKey);
            initialAnswers = {};
          }
        } catch (e) {
          console.error("로컬 스토리지 데이터 오염 감지, 초기화 진행", e);
          initialAnswers = {};
          localStorage.removeItem(draftKey);
        }
      }
    }

    setFormData(initialAnswers);
    
   let questions = [];
   try {
     questions = typeof survey.questions === 'string' 
       ? JSON.parse(survey.questions) 
       : (survey.questions || []);
   } catch (e) {
     console.error("문항 파싱 오류:", e);
   }
    
   const sectionsOrder: (string | null)[] = [];
   if (questions.length > 0 && questions[0].type !== 'SECTION') sectionsOrder.push(null);
   questions.filter((q: any) => q.type === 'SECTION').forEach((s: any) => sectionsOrder.push(s.id));
   
   // 🚀 수정/임시저장: 답변으로 분기 경로(sectionHistory) 복원 · 신규: 첫 섹션만
   const hasLoadedAnswers = Object.keys(initialAnswers).length > 0;
   if (hasLoadedAnswers) {
     const restored = buildSectionHistoryFromAnswers(questions, initialAnswers, 'general');
     const history = restored.length > 0
       ? restored
       : (sectionsOrder.length > 0 ? [sectionsOrder[0]] : []);
     setSectionHistory(history);
     setCurrentSectionId(history[history.length - 1] ?? null);
   } else {
     const initialSection = sectionsOrder.length > 0 ? sectionsOrder[0] : null;
     setCurrentSectionId(initialSection);
     setSectionHistory(sectionsOrder.length > 0 ? [sectionsOrder[0]] : []);
   }
      
    setActiveFullScreenSurvey({ ...survey, questions, isEditMode });
  };
  
  const handleSaveDraft = () => {
    if (!activeFullScreenSurvey) return; // 🚀 가드 추가
    try {
      const payload = {
        updatedAt: activeFullScreenSurvey.updatedAt,
        answers: formData
      };
      const safeEmail = currentUser?.email || 'unknown_user';
      localStorage.setItem(`survey_draft_${activeFullScreenSurvey.id}_${safeEmail}`, JSON.stringify(payload));
      alert('💾 작성 중인 내용이 안전하게 임시 저장되었습니다.');
    } catch (e) {
      alert('⚠️ 파일 첨부 용량 초과로 임시 저장이 실패했습니다. (파일을 제외한 기입 내용만 임시 저장됩니다)');
    }
  };
  
// 🚀 [추가]: 다단계 분기 가드를 반영한 고도화 네비게이션 컨트롤러
const handleNextSection = () => {
  const activeQuestions = activeFullScreenSurvey?.questions || [];
  
  // 1. 현재 소속된 섹션 문항들에 대한 즉석 필수 검증 (중도 방지)
  const currentSectionQuestions = activeQuestions.filter((q: any) => {
    if (q.type === 'SECTION') return false;
    return getParentSectionId(q, activeQuestions) === currentSectionId;
  });

  for (const q of currentSectionQuestions) {
    if (q.isRequired) {
      if (q.type === 'SEARCH_ADDRESS') {
        if (!formData[q.id]?.zipCode || !formData[q.id]?.roadAddress || !formData[q.id]?.detailAddress) {
          return alert(`📍 [${q.title}]의 우편번호 및 상세주소를 입력해 주세요.`);
        }
      } else if (q.type === 'FILE') {
        if (!formData[q.id]?.fileName) {
          return alert(`📎 [${q.title}]에 필수 서식을 첨부해 주세요.`);
        }
      } else if (!formData[q.id] || formData[q.id].length === 0) {
        return alert(`✏️ [${q.title}] 문항은 필수 응답 항목입니다.`);
      }
    }
  }

  // 2. 분기(Jump): 단일/다중선택 옵션 + 주소·문항 레벨 goToSectionId
  let nextSecId: string | null = null;
  for (const q of currentSectionQuestions) {
    const target = resolveBranchTarget(q, formData, 'general');
    if (target) {
      nextSecId = target;
      break;
    }
  }

  // 분기가 없으면 순차 목록 이동
  if (!nextSecId) {
    const nextIdx = sectionsOrder.indexOf(currentSectionId) + 1;
    nextSecId = nextIdx < sectionsOrder.length ? sectionsOrder[nextIdx] : 'SUBMIT';
  }

  if (nextSecId === 'SUBMIT') {
    if (confirm('🏁 분기 조건에 따라 더 이상 진행할 단계가 없습니다. 이대로 최종 답변서를 제출하시겠습니까?')) {
      handleSubmitForm();
    }
    return;
  }

  if (nextSecId) {
    setCurrentSectionId(nextSecId);
    setSectionHistory(prev => [...prev, nextSecId]);
  }
};

const handlePrevSection = () => {
  if (sectionHistory.length <= 1) return;
  const updatedHistory = [...sectionHistory];
  updatedHistory.pop(); // 현재 내역 탈출
  const prevSecId = updatedHistory[updatedHistory.length - 1];
  setCurrentSectionId(prevSecId);
  setSectionHistory(updatedHistory); // 이전 흔적으로 안전 워프
};

  const handleSubmitForm = async () => {
    // 🚀 답변 기준 분기 경로로 검증 (수정 모드 sectionHistory 미복원 오차단/검증 누락 방지)
    const visibleQuestions = getVisibleQuestionsByBranch(
      activeFullScreenSurvey.questions || [],
      formData,
      'general'
    ).filter((q: any) => q.type !== 'SECTION');

    for (const q of visibleQuestions) {
      if (q.isRequired) {
        if (q.type === 'SEARCH_ADDRESS') {
          if (!formData[q.id]?.zipCode || !formData[q.id]?.roadAddress || !formData[q.id]?.detailAddress) {
            return alert(`📍 [${q.title}]의 우편번호 및 상세주소를 완벽히 기입해 주세요.`);
          }
        } else if (q.type === 'FILE') {
          if (!formData[q.id]?.fileName) {
            return alert(`📎 [${q.title}]에 필수 파일을 첨부해 주세요.`);
          }
        } else if (!formData[q.id] || formData[q.id].length === 0) {
          return alert(`✏️ [${q.title}] 문항은 필수 응답 항목입니다.`);
        }
      }
    }

    if (!confirm(activeFullScreenSurvey.isEditMode ? '답변 수정을 완료하시겠습니까?' : '설문을 최종 제출하시겠습니까?')) return;
  
    try {
      const res = await fetch('/api/survey/general', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SUBMIT_RESPONSE',
          surveyId: activeFullScreenSurvey.id,
          userEmail: currentUser?.email,
          answers: formData
        })
      });
     
      if (res.ok) {
        const submittedDate = formatKSTDateTimeMinute(new Date());
        const nextResponses = { 
          ...myResponses, 
          [activeFullScreenSurvey.id]: {
            submittedAt: submittedDate,
            answers: activeFullScreenSurvey.isAnonymous ? {} : formData,
            isApproved: false,
          },
        };
        
        setMyResponses(nextResponses);
        const safeEmail = currentUser?.email || 'unknown_user';
        localStorage.removeItem(`survey_draft_${activeFullScreenSurvey.id}_${safeEmail}`);
        
        alert('✅ 설문 응답 및 수정 사항이 시스템에 성공적으로 제출되었습니다.');
        setActiveFullScreenSurvey(null);
        
        // 🚀 [수정 완료]: 제출 후 내 응답(GET_RESPONSES)이 아닌 전사 재고 통계(GET_STATS)를 직접 호출하여 완벽 동기화
        fetch('/api/survey/general', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'GET_STATS' }),
          cache: 'no-store'
        }).then(r => r.ok ? r.json() : null).then(statsData => {
          if (statsData && statsData.stockUsage) {
            setStockUsage(statsData.stockUsage);
          }
        }).catch(e => console.error("재고 동기화 실패", e));

      } else {
        alert('❌ 서버 제출 처리에 실패했습니다.');
      }
    } catch (error) {
      console.error(error);
      alert('❌ 네트워크 통신 오류가 발생했습니다.');
    }
  };
  
  const formatAnswerForView = (q: any, answers: any) => {
    if (!answers) return '응답 없음';
    if (q.type === 'SEARCH_ADDRESS') {
      const zip = answers[`${q.id}_zip`] || '';
      const road = answers[`${q.id}_road`] || '';
      const detail = answers[`${q.id}_detail`] || '';
      return zip ? `[${zip}] ${road} ${detail}` : '입력된 주소가 없습니다.';
    }
    if (q.type === 'CALENDAR') return answers[q.id] || '미지정';
    if (Array.isArray(answers[q.id])) return answers[q.id].join(', ');
    if (q.type === 'FILE') return answers[q.id]?.fileName || '첨부파일 없음';
    return answers[q.id] || '응답 없음';
  };
  
  // 🚀 [복구]: 누락되었던 섹션/페이지 렌더링용 핵심 변수 복구
  const activeQuestions = activeFullScreenSurvey?.questions || [];
  const hasSections = activeQuestions.some((q: any) => q.type === 'SECTION');
  const sectionsOrder: (string | null)[] = [];
  if (activeQuestions.length > 0 && activeQuestions[0].type !== 'SECTION') sectionsOrder.push(null);
  activeQuestions.filter((q: any) => q.type === 'SECTION').forEach((s: any) => sectionsOrder.push(s.id));
  const currentSectionIndex = sectionsOrder.indexOf(currentSectionId);
  const isLastSection = !hasSections || currentSectionIndex === sectionsOrder.length - 1;
     
  const renderedQuestions = activeQuestions.filter((q: any, idx: number) => {
    if (!hasSections) return true;
    if (q.type === 'SECTION') return q.id === currentSectionId;
    const lastSection = activeQuestions.slice(0, idx + 1).reverse().find((item: any) => item.type === 'SECTION');
    return (lastSection ? lastSection.id : null) === currentSectionId;
  });
     
  if (loading) return <LoadingState />;
  
  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in text-[11px]">
      
      {/* 마케팅 배너 공통 규격: label 10px / title 2xl / desc xs · mb-2.5 · mt-3 — register와 동일 */}
      <div className="w-full bg-gradient-to-r from-slate-950 via-slate-900 to-slate-800 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
        <div className="absolute right-0 top-0 w-64 h-64 bg-indigo-500/12 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
        <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-slate-500/10 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
        <div className="relative z-10">
          <h3 className="text-[10px] font-medium uppercase tracking-widest text-indigo-400 mb-2.5">
            MY GENERAL SURVEYS & HISTORY
          </h3>
          <h1 className="text-2xl tracking-tight leading-none">
            <span className="text-indigo-400 font-normal">{currentUser?.name || '임직원'} 님</span>
            <span className="text-white/30 font-normal mx-2.5">|</span>
            <span className="text-white font-medium">나의 참여 이력</span>
          </h1>
          <p className="text-slate-400 text-xs mt-3 leading-relaxed">
            제출내역 조회 및 공고 마감 전 변경 가능 이력을 확인합니다.
          </p>
        </div>
      </div>
  
      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden mt-6">
        <HeaderLight title="내가 제출한 설문 리스트" count={eligibleSurveys.length} />
  
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left border-collapse text-[11px] font-medium text-slate-700">
            <colgroup>
              <col className="w-[4%]" />
              <col className="w-[8%]" />
              <col className="w-[9%]" />
              <col className="w-[18%]" />
              <col className="w-[7%]" />
              <col className="w-[8%]" />
              <col className="w-[14%]" />
              <col className="w-[18%]" />
              <col className="w-[14%]" />
            </colgroup>
            <thead className="bg-slate-100 text-slate-700 text-[11px] font-medium border-b border-slate-200">
              <tr>
                <th className="py-3 pl-4 text-center">NO</th>
                <th className="py-3 px-2 text-center">식별코드</th>
                <th className="py-3 px-2 text-center">게시일</th>
                <th className="py-3 px-3 text-left">게시명</th>
                <th className="py-3 px-2 text-center">익명여부</th>
                <th className="py-3 px-2 text-center">대상</th>
                <th className="py-3 px-2 text-center">나의 제출 일시</th>
                <th className="py-3 px-2 text-center">기간</th>
                <th className="py-3 pr-4 text-center">상태 / 액션</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-slate-100">
              {paginatedEligible.map((survey: any, index: number) => {
                const isAnonymousAndSubmitted = survey.isAnonymous && Boolean(myResponses[survey.id]);
                
                // 💡 1. KST 마감·D-day
                const rawTime = (survey.endTime || '').trim();
                const timeStr = rawTime === '' ? '23:59' : rawTime;
                const isTimeOver = typeof survey.endDate === 'string' && survey.endDate.includes('-')
                  ? isPastKSTDeadline(survey.endDate, timeStr)
                  : false;
                
                let dDayText = null;
                if (!isTimeOver && typeof survey.endDate === 'string') {
                  const pureDaysDiff = getKSTDaysUntil(survey.endDate);
                  if (pureDaysDiff === 0) dDayText = "D-Day";
                  else if (pureDaysDiff > 0 && pureDaysDiff <= 3) dDayText = `D-${pureDaysDiff}`;
                }
     
                return (
                  <tr key={survey.id} className={`transition-colors h-14 ${isTimeOver ? 'bg-slate-50/70 opacity-60 grayscale' : 'hover:bg-slate-50/50'}`}>
                    <td className="text-center text-slate-400 pl-4">{eligibleSurveys.length - ((eligiblePage - 1) * eligibleItemsPerPage + index)}</td>
                    <td className="text-center font-mono text-slate-500 whitespace-nowrap">{survey.code || '-'}</td>
                    <td className="text-center text-slate-500 whitespace-nowrap">{survey.postDate}</td>
                    <td className="px-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`truncate ${isTimeOver ? 'text-slate-500' : 'text-slate-900'}`}>{survey.title}</span>
                        {dDayText && (
                          <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded font-medium animate-pulse ${
                            dDayText === 'D-Day' 
                              ? 'bg-red-600 text-white' 
                              : 'bg-amber-400 text-amber-950'
                          }`}>
                            {dDayText}
                          </span>
                        )}
                        {isTimeOver && <span className="shrink-0 bg-slate-500 text-white text-[10px] px-1.5 py-0.5 rounded font-medium">종료됨</span>}
                      </div>
                    </td>
                    <td className="text-center">
                      <span className={`inline-block px-2 py-0.5 border rounded text-[11px] ${survey.isAnonymous ? 'bg-slate-800 text-white border-slate-950' : 'text-slate-400 border-slate-200'}`}>
                        {survey.isAnonymous ? '익명' : '기명'}
                      </span>
                    </td>
                    <td className="text-center text-slate-500 px-2 truncate">{survey.target}</td>
                    <td className="text-center text-slate-700 px-2 whitespace-nowrap">{myResponses[survey.id]?.submittedAt || '-'}</td>
                    <td className={`text-center whitespace-nowrap px-2 ${
                      isTimeOver ? 'text-slate-400'
                      : dDayText === 'D-Day' ? 'text-red-500'
                      : dDayText ? 'text-amber-600'
                      : 'text-slate-600'
                    }`}>
                      {survey.startDate} ~ {survey.endDate} ({timeStr})
                    </td>
                    <td className="text-center pr-4">
                      {isTimeOver ? (
                        <button disabled className="w-full py-1.5 rounded-lg text-[11px] font-medium shadow-sm border bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed">
                          기간종료 (수정불가)
                        </button>
                      ) : (
                        <button onClick={() => handleOpenSurvey(survey, true)} disabled={isAnonymousAndSubmitted} className={`w-full py-1.5 rounded-lg text-[11px] font-medium transition-all shadow-sm border ${isAnonymousAndSubmitted ? 'bg-slate-50 border-slate-200 text-slate-300 cursor-not-allowed line-through' : 'bg-white border-blue-200 text-blue-600 hover:bg-blue-50'}`}>
                          {isAnonymousAndSubmitted ? '익명 서식 변경 불가' : '답변 내역 수정'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {eligibleSurveys.length === 0 && <tr><td colSpan={9} className="py-16 text-center text-slate-400 bg-slate-50/30">현재 변경 가능한 활성 제출 내역이 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
        {eligibleSurveys.length > 0 && (
          <WindowedPagination
            currentPage={eligiblePage}
            totalPages={totalEligiblePages}
            onPageChange={setEligiblePage}
          />
        )}
      </div>
     
{/* 📁 참여 이력 보관함 — 소모품 지급요청 내역과 동일 톤 */}
      <div className="mt-6 bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden animate-in fade-in duration-300 slide-in-from-top-4">
        <div
          className={`p-4 px-6 bg-slate-200/70 flex flex-wrap items-center justify-between gap-4 ${
            isHistoryOpen ? 'border-b border-slate-300' : ''
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <button
              type="button"
              onClick={() => setIsHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-2 min-w-0 rounded-lg hover:bg-white/50 px-1.5 py-1 -ml-1.5 transition-colors"
              aria-expanded={isHistoryOpen}
              title={isHistoryOpen ? '내역 접기' : '내역 펼치기'}
            >
              <span
                className={`text-slate-500 text-[10px] font-medium transition-transform ${
                  isHistoryOpen ? 'rotate-90' : ''
                }`}
                aria-hidden
              >
                ▶
              </span>
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
              <h2 className="text-sm font-medium text-slate-800 tracking-tight">
                나의 참여 이력 보관함
              </h2>
            </button>
            <span className="inline-flex items-center h-6 text-[11px] font-medium px-2.5 rounded-md bg-slate-300/80 text-slate-700 border border-transparent leading-none">
              {filteredHistory.length}건
            </span>
            {!isHistoryOpen && (
              <button
                type="button"
                onClick={() => setIsHistoryOpen(true)}
                className="text-[11px] font-medium text-indigo-600 hover:underline"
              >
                펼치기
              </button>
            )}
          </div>

          <div className="soh-filter-bar flex items-center gap-2 flex-wrap">
            {isHistoryOpen && (
              <>
                <div className="relative group/filter flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 shadow-sm">
                  <span className="text-[11px] font-medium text-slate-400 uppercase">연도</span>
                  <select
                    value={historyYear}
                    onChange={(e) => setHistoryYear(e.target.value)}
                    className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
                  >
                    <option value="ALL">전체</option>
                    {availableYears.map((year) => (
                      <option key={year} value={year}>
                        {year}년
                      </option>
                    ))}
                  </select>
                  <div className="w-px h-3.5 bg-slate-300 mx-0.5" />
                  <span className="text-[11px] font-medium text-slate-400 uppercase">월별</span>
                  <select
                    value={historyMonth}
                    onChange={(e) => setHistoryMonth(e.target.value)}
                    className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
                  >
                    <option value="ALL">전체</option>
                    {availableMonths.map((month) => (
                      <option key={month} value={month}>
                        {month}월
                      </option>
                    ))}
                  </select>
                </div>
                <div className="relative w-44">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[11px]">
                    🔍
                  </span>
                  <input
                    type="text"
                    placeholder="게시명 검색..."
                    value={historyTitleQuery}
                    onChange={(e) => setHistoryTitleQuery(e.target.value)}
                    className="w-full pl-7 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:border-indigo-500 shadow-sm transition-colors placeholder:font-medium"
                  />
                </div>
              </>
            )}
          </div>
        </div>

        {isHistoryOpen && (
          <div className="bg-white animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left border-collapse min-w-[960px]">
                <colgroup>
                  <col className="w-[48px]" />
                  <col className="w-[90px]" />
                  <col className="w-[100px]" />
                  <col />
                  <col className="w-[72px]" />
                  <col className="w-[100px]" />
                  <col className="w-[140px]" />
                  <col className="w-[180px]" />
                  <col className="w-[120px]" />
                </colgroup>
                <thead className="bg-slate-100 text-[11px] font-semibold text-[#333333] border-b border-slate-200">
                  <tr>
                    <th className="h-12 pl-4 text-center">NO</th>
                    <th className="h-12 px-2 text-center whitespace-nowrap">식별코드</th>
                    <th className="h-12 px-2 text-center whitespace-nowrap">게시일</th>
                    <th className="h-12 px-2 text-left">게시명</th>
                    <th className="h-12 px-2 text-center">익명여부</th>
                    <th className="h-12 px-2 text-center">대상</th>
                    <th className="h-12 px-2 text-center whitespace-nowrap">나의 제출 일시</th>
                    <th className="h-12 px-2 text-center whitespace-nowrap">기간</th>
                    <th className="h-12 pr-4 text-center">결과 열람</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-normal text-[#333333]">
                  {paginatedHistory.map((survey: any, index: number) => {
                    return (
                      <tr
                        key={survey.id}
                        className="h-12 hover:bg-slate-50/50 transition-colors"
                      >
                        <td className="pl-4 text-center tabular-nums text-slate-500">
                          {filteredHistory.length -
                            ((historyPage - 1) * historyItemsPerPage + index)}
                        </td>
                        <td className="px-2 text-center font-mono text-slate-500 whitespace-nowrap">
                          {survey.code || '-'}
                        </td>
                        <td className="px-2 text-center whitespace-nowrap tabular-nums">
                          {survey.postDate}
                        </td>
                        <td className="px-2 text-left min-w-0">
                          <span className="font-medium block truncate" title={survey.title}>
                            {survey.title}
                          </span>
                        </td>
                        <td className="px-2 text-center">
                          <span
                            className={`inline-block px-2 py-0.5 border rounded text-[11px] font-medium ${
                              survey.isAnonymous
                                ? 'bg-slate-700 text-white border-slate-900'
                                : 'text-slate-400 border-slate-200'
                            }`}
                          >
                            {survey.isAnonymous ? '익명' : '기명'}
                          </span>
                        </td>
                        <td className="px-2 text-center text-slate-500 truncate">
                          {survey.target}
                        </td>
                        <td className="px-2 text-center whitespace-nowrap tabular-nums">
                          {survey.submittedAt}
                        </td>
                        <td className="px-2 text-center whitespace-nowrap text-slate-600">
                          {survey.startDate} ~ {survey.endDate} (
                          {survey.endTime || '23:59'})
                        </td>
                        <td className="px-2 pr-4 text-center">
                          {survey.isAnonymous ? (
                            <button
                              type="button"
                              disabled
                              title="익명 설문은 제출 후 본인에게도 명세 열람이 불가합니다."
                              className="inline-block px-2 py-0.5 rounded text-[11px] font-medium border bg-slate-50 border-slate-200 text-slate-300 cursor-not-allowed"
                            >
                              익명 열람 불가
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                let builderQuestions = [];
                                try {
                                  builderQuestions =
                                    typeof survey.questions === 'string'
                                      ? JSON.parse(survey.questions)
                                      : survey.questions || [];
                                } catch (e) {
                                  console.error('문항 파싱 오류:', e);
                                }
                                setViewSurveyHistory({
                                  ...survey,
                                  questions: builderQuestions,
                                });
                              }}
                              className="inline-block px-2 py-0.5 rounded text-[11px] font-medium border bg-white border-slate-200 text-slate-600 hover:bg-slate-50 transition-colors"
                            >
                              명세 기록 열람
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredHistory.length === 0 && (
                    <tr>
                      <td
                        colSpan={9}
                        className="p-16 text-center text-slate-400 text-[11px]"
                      >
                        보관 처리된 완료 내역이 없습니다.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredHistory.length > 0 && (
              <WindowedPagination
                currentPage={historyPage}
                totalPages={totalHistoryPages}
                onPageChange={setHistoryPage}
              />
            )}
          </div>
        )}
      </div>
     
      {/* 설문 수정 풀스크린 에디터 */}
      {activeFullScreenSurvey && (
        <div className="fixed inset-0 bg-slate-50 z-[500] overflow-y-auto flex flex-col text-[11px] animate-in slide-in-from-bottom-8 duration-300">
          <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center shadow-sm z-10">
            <div className="flex items-center gap-4">
              <button onClick={() => { if(confirm('작성을 중단하고 나가시겠습니까?')) setActiveFullScreenSurvey(null); }} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl font-medium text-xs text-slate-600">⬅️ 나가기</button>
              <div className="h-6 w-px bg-slate-200 mx-1"></div>
              <h1 className="text-base font-medium text-slate-800">{activeFullScreenSurvey.title}</h1>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={handleSaveDraft} className="px-5 py-2.5 bg-slate-800 text-white rounded-xl text-xs font-medium shadow-sm">💾 중간 저장</button>
            </div>
          </div>
          <div className="flex-1 w-full max-w-[800px] mx-auto py-10 px-4 pb-32 space-y-6 relative">
            {zoomedImage && (
              <div className="fixed inset-0 z-[600] flex items-center justify-center bg-slate-900/90 backdrop-blur-sm p-4 cursor-zoom-out animate-in fade-in duration-200" onClick={() => setZoomedImage(null)}>
                <div className="relative max-w-5xl max-h-[90vh] flex items-center justify-center">
                  <img src={zoomedImage} alt="Zoomed Area" className="max-w-full max-h-[85vh] object-contain rounded-2xl shadow-2xl cursor-default" onClick={(e) => e.stopPropagation()} />
                  <button className="absolute -top-12 right-0 text-white font-medium text-lg bg-black/40 hover:bg-black/80 w-9 h-9 rounded-full flex items-center justify-center transition-colors" onClick={() => setZoomedImage(null)}>✕</button>
                </div>
              </div>
            )}
            
            {renderedQuestions.map((q: any) => {
              if (q.type === 'SECTION') return (
                <div key={q.id} className="bg-blue-900 text-white p-5 rounded-2xl shadow-sm border border-blue-950 mb-2">
                  <h3 className="text-sm font-medium flex items-center gap-1.5">🔖 {q.title}</h3>
                  {q.description && <p className="text-[10px] text-blue-200 mt-2 font-medium whitespace-pre-wrap">{q.description}</p>}
                </div>
              );
              return (
                <div key={q.id} className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                  <div>
                    <h4 className="font-medium text-slate-800 text-xs flex items-center gap-1">{q.title} {q.isRequired && <span className="text-red-500 font-medium">*</span>}</h4>
                    {q.description && <p className="text-[10px] text-slate-400 mt-1 font-medium whitespace-pre-wrap">💡 {q.description}</p>}
                    {q.referenceLink && <a href={q.referenceLink} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block px-2.5 py-1 bg-blue-50 text-blue-600 rounded text-[9px] font-medium border border-blue-100 hover:bg-blue-100">🔗 관련 참고 링크 열기</a>}
                    {q.questionImageUrl && <img src={q.questionImageUrl} alt="guide" onClick={() => setZoomedImage(q.questionImageUrl)} className="mt-3 max-h-40 rounded-xl object-contain border cursor-pointer hover:ring-2 hover:ring-blue-500 transition-all hover:scale-[1.01]" />}
                  </div>
     
                  {q.type === 'CHOICE_SINGLE' && (
                    <div className="space-y-2 pt-1">
                      {q.options?.map((opt: any, oIdx: number) => {
                        const limit = opt.stockLimit;
                        let usedCount = stockUsage[activeFullScreenSurvey.id]?.[`${q.id}_${opt.label}`] || 0;
                        
                        const myPastAnswers = myResponses[activeFullScreenSurvey.id]?.answers || {};
                        const wasCheckedByMe = myPastAnswers[q.id] === opt.label;
                          
                        if (wasCheckedByMe && usedCount > 0) {
                          usedCount = usedCount - 1; 
                        }
       
                        const isStockLimited = limit !== undefined && limit !== null && limit !== '';
                        const remaining = isStockLimited ? Number(limit) - usedCount : null;
                        const isOutOfStock = isStockLimited && remaining! <= 0;
                        const isChecked = formData[q.id] === opt.label;

                        return (
                          <label key={oIdx} className={`flex items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl transition-colors ${
                            isOutOfStock 
                            ? 'bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed grayscale select-none' 
                            : isChecked ? 'border-blue-500 bg-blue-50/30 cursor-pointer' : 'border-slate-200 hover:bg-blue-50/40 cursor-pointer'
                          }`}>
                            <input type="radio" name={q.id} disabled={isOutOfStock} checked={isChecked} onChange={() => {
                              handleInputChange(q.id, opt.label); // 다음 단계 클릭 시 분기 연산 처리하도록 이관
                            }} className="w-3.5 h-3.5 accent-blue-600" />
                            <div className="flex flex-col flex-1">
                              <span className={`font-medium ${isOutOfStock ? 'text-slate-400 line-through' : 'text-slate-700'}`}>{opt.label}</span>
                              {isOutOfStock ? (
                                <span className="text-[10px] w-fit mt-1 font-medium bg-red-100 text-red-600 border border-red-200 px-1.5 py-0.5 rounded shadow-sm animate-pulse">SOLD OUT</span>
                              ) : isStockLimited ? (
                                <span className="text-[10px] w-fit mt-1 font-medium text-pink-600 bg-pink-50 border border-pink-100 px-1.5 py-0.5 rounded shadow-sm">잔여: {remaining}개 {wasCheckedByMe && <span className="text-[9px] text-teal-600">(기존 내 선택)</span>}</span>
                              ) : null}
                              {opt.referenceLink && <a href={opt.referenceLink} target="_blank" rel="noopener noreferrer" className="text-[9px] text-blue-500 hover:underline mt-0.5 w-fit" onClick={e => e.stopPropagation()}>🔗 상세 명세 링크</a>}
                              {opt.imageUrl && <img src={opt.imageUrl} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setZoomedImage(opt.imageUrl); }} className="mt-2 max-h-24 object-contain rounded border bg-white w-fit cursor-pointer hover:ring-2 hover:ring-blue-500 transition-all hover:scale-[1.02]" />}
                            </div>
                          </label>
                        )
                      })}
                    </div>
                  )}
     
                  {q.type === 'CHOICE_MULTI' && (
                    <div className="space-y-2 pt-1">
                      {q.options?.map((opt: any, oIdx: number) => {
                        const limit = opt.stockLimit;
                        let usedCount = stockUsage[activeFullScreenSurvey.id]?.[`${q.id}_${opt.label}`] || 0;
                        
                        const myPastAnswers = myResponses[activeFullScreenSurvey.id]?.answers || {};
                        const wasCheckedByMe = (myPastAnswers[q.id] || []).includes(opt.label);
                          
                        if (wasCheckedByMe && usedCount > 0) {
                          usedCount = usedCount - 1; 
                        }
       
                        const isStockLimited = limit !== undefined && limit !== null && limit !== '';
                        const remaining = isStockLimited ? Number(limit) - usedCount : null;
                        const isOutOfStock = isStockLimited && remaining! <= 0;
                        const isChecked = (formData[q.id] || []).includes(opt.label);

                        return (
                          <label key={oIdx} className={`flex items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl transition-colors ${
                            isOutOfStock 
                            ? 'bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed grayscale select-none' 
                            : isChecked ? 'border-blue-500 bg-blue-50/30 cursor-pointer' : 'border-slate-200 hover:bg-blue-50/40 cursor-pointer'
                          }`}>
                            <input type="checkbox" disabled={isOutOfStock} checked={isChecked} onChange={(e) => handleCheckboxChange(q.id, opt.label, e.target.checked)} className="w-3.5 h-3.5 accent-blue-600 rounded" />
                            <div className="flex flex-col flex-1">
                              <span className={`font-medium ${isOutOfStock ? 'text-slate-400 line-through' : 'text-slate-700'}`}>{opt.label}</span>
                              {isOutOfStock ? (
                                <span className="text-[10px] w-fit mt-1 font-medium bg-red-100 text-red-600 border border-red-200 px-1.5 py-0.5 rounded shadow-sm animate-pulse">SOLD OUT</span>
                              ) : isStockLimited ? (
                                <span className="text-[10px] w-fit mt-1 font-medium text-pink-600 bg-pink-50 border border-pink-100 px-1.5 py-0.5 rounded shadow-sm">잔여: {remaining}개 {wasCheckedByMe && <span className="text-[9px] text-teal-600">(기존 내 선택)</span>}</span>
                              ) : null}
                              {opt.referenceLink && <a href={opt.referenceLink} target="_blank" rel="noopener noreferrer" className="text-[9px] text-blue-500 hover:underline mt-0.5 w-fit" onClick={e => e.stopPropagation()}>🔗 관련 링크</a>}
                              {opt.imageUrl && <img src={opt.imageUrl} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setZoomedImage(opt.imageUrl); }} className="mt-2 max-h-24 object-contain rounded border bg-white w-fit cursor-pointer hover:ring-2 hover:ring-blue-500 transition-all hover:scale-[1.02]" />}
                            </div>
                          </label>
                        )
                      })}
                    </div>
                  )}
     
                  {q.type === 'TEXT_SHORT' && <input type="text" value={formData[q.id] || ''} onChange={(e) => handleInputChange(q.id, e.target.value)} className="w-full p-3 border border-slate-200 rounded-xl outline-none focus:border-blue-500 font-medium bg-slate-50 focus:bg-white text-xs" placeholder="답변 내용을 작성해 주세요." />}
                  {q.type === 'TEXT_LONG' && <textarea value={formData[q.id] || ''} onChange={(e) => handleInputChange(q.id, e.target.value)} className="w-full p-3 border border-slate-200 rounded-xl outline-none focus:border-blue-500 font-medium bg-slate-50 focus:bg-white text-xs min-h-[100px] whitespace-pre-wrap" placeholder="세부적인 의견을 여러 줄로 입력하실 수 있습니다." />}
                  
                  {q.type === 'SCALE' && (
                    <div className="flex items-center justify-between bg-slate-50 p-4 border border-slate-200 rounded-xl">
                      <span className="font-medium text-slate-400">매우 미흡</span>
                      <div className="flex gap-2">
                        {Array.from({ length: q.scaleMax || 5 }, (_, i) => i + 1).map((n) => (
                          <button key={n} type="button" onClick={() => handleInputChange(q.id, n)} className={`w-8 h-8 rounded-full font-mono font-medium border transition-all text-xs ${formData[q.id] === n ? 'bg-blue-600 text-white border-blue-600 shadow-md scale-110' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'}`}>{n}</button>
                        ))}
                      </div>
                      <span className="font-medium text-slate-600">매우 우수</span>
                    </div>
                  )}
     
                  {q.type === 'SEARCH_ADDRESS' && (
                    <div className="space-y-2 bg-slate-50 p-4 rounded-xl border">
                      <button type="button" onClick={() => openPostcodeEngine(q.id)} className="px-4 py-2 bg-slate-900 text-white font-medium rounded-lg hover:bg-slate-800 transition-colors">🔍 주소지 검색 찾기</button>
                      {formData[q.id]?.roadAddress && (
                        <div className="p-3 bg-white rounded border space-y-1 text-[10px] font-medium text-slate-700"><p>우편번호: <span className="text-blue-600">{formData[q.id]?.zipCode}</span></p><p>기본주소: {formData[q.id]?.roadAddress}</p></div>
                      )}
                      <input type="text" placeholder="상세 건물명 및 동/호수" value={formData[q.id]?.detailAddress || ''} onChange={(e) => setFormData(prev => ({...prev, [q.id]: { ...(prev[q.id] || {}), detailAddress: e.target.value }}))} className="w-full p-2.5 border rounded-lg bg-white outline-none focus:border-blue-500 font-medium" />
                    </div>
                  )}
     
                  {q.type === 'CALENDAR' && <input type="date" value={formData[q.id] || ''} onChange={(e) => handleInputChange(q.id, e.target.value)} className="p-3 border rounded-xl bg-slate-50 font-medium text-slate-700 outline-none focus:border-blue-500" />}
     
                  {q.type === 'FILE' && (
                    <div className="space-y-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                      {q.templateFileName && (
                        <div className="flex items-center justify-between bg-white p-3 rounded-lg border border-blue-100 shadow-sm"><div className="flex items-center gap-2"><span className="text-base">📥</span><div><p className="font-medium text-slate-700">{q.templateFileName}</p><p className="text-[9px] text-slate-400 font-medium">작성 가이드라인 양식을 다운로드 하세요.</p></div></div><button type="button" onClick={() => { if (q.templateFileData) fetch(q.templateFileData).then(r => r.blob()).then(blob => saveAs(blob, q.templateFileName!)); }} className="px-3 py-1.5 bg-blue-50 text-blue-600 rounded font-medium border border-blue-100 hover:bg-blue-100">양식 받기</button></div>
                      )}
                      <div className="border-2 border-dashed border-slate-200 rounded-xl p-4 bg-white text-center">
                        {formData[q.id]?.fileName ? (
                          <div className="flex items-center justify-between text-left font-medium text-slate-700"><span>📎 첨부됨: {formData[q.id].fileName}</span><button type="button" onClick={() => handleInputChange(q.id, null)} className="text-red-400 font-medium hover:underline">취소</button></div>
                        ) : (
                          <label className="cursor-pointer text-blue-600 font-medium hover:underline">➕ 기재 완료한 파일 업로드 하기<input type="file" className="hidden" onChange={(e) => handleUserFileUpload(q.id, e)} accept=".hwp,.pdf,.doc,.docx,.xls,.xlsx" /></label>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
     
     <div className="pt-4 flex justify-between gap-4">
              {hasSections && sectionHistory.length > 1 && (
                <button type="button" onClick={handlePrevSection} className="px-5 py-3.5 bg-white border border-slate-300 rounded-xl font-medium text-slate-600 shadow-sm hover:bg-slate-50">◀ 이전 단계</button>
              )}
              {!isLastSection ? (
                <button type="button" onClick={handleNextSection} className="flex-1 py-3.5 bg-blue-600 text-white font-medium text-xs rounded-xl shadow-lg hover:bg-blue-700 transition-all">다음 단계 진행하기 ▶</button>
              ) : (
                <button type="button" onClick={handleSubmitForm} className="flex-1 py-3.5 bg-slate-900 text-white font-medium text-xs rounded-xl shadow-lg hover:bg-black transition-all">💾 {activeFullScreenSurvey.isEditMode ? '수정 완료' : '최종 답변서 제출하기'}</button>
              )}
            </div>
          </div>
        </div>
      )}
     
      {/* 뷰어 모달 */}
      {viewSurveyHistory && (
        <div className="fixed inset-0 bg-slate-50 z-[500] overflow-y-auto flex flex-col animate-in slide-in-from-bottom-8 duration-300">
          <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center shadow-sm z-10">
            <div className="flex items-center gap-4">
              <button onClick={() => setViewSurveyHistory(null)} className="px-5 py-2.5 bg-slate-800 rounded-xl font-medium text-xs text-white hover:bg-black">조회 종료</button>
              <h1 className="text-base font-medium text-slate-800">{viewSurveyHistory.title}</h1>
            </div>
          </div>
          <div className="flex-1 w-full max-w-[800px] mx-auto py-10 px-4 space-y-6 pb-32 relative">
            {zoomedImage && (
              <div className="fixed inset-0 z-[600] flex items-center justify-center bg-slate-900/90 backdrop-blur-sm p-4 cursor-zoom-out animate-in fade-in duration-200" onClick={() => setZoomedImage(null)}>
                <div className="relative max-w-5xl max-h-[90vh] flex items-center justify-center">
                  <img src={zoomedImage} alt="Zoomed Area" className="max-w-full max-h-[85vh] object-contain rounded-2xl shadow-2xl cursor-default" onClick={(e) => e.stopPropagation()} />
                  <button className="absolute -top-12 right-0 text-white font-medium text-lg bg-black/40 hover:bg-black/80 w-9 h-9 rounded-full flex items-center justify-center transition-colors" onClick={() => setZoomedImage(null)}>✕</button>
                </div>
              </div>
            )}
            
            {viewSurveyHistory.questions?.map((q: any, i: number) => {
              if (q.type === 'SECTION') return null;
              const ans = viewSurveyHistory.myAnswers?.[q.id];
              let ansStr = '내용 없음';
              if (ans !== undefined && ans !== null && ans !== '') {
                if (typeof ans === 'object' && !Array.isArray(ans)) {
                  if (ans.fileName) {
                    ansStr = `📎 [첨부파일] ${ans.fileName}`;
                  } else if (ans.roadAddress) {
                    ansStr = `📍 [${ans.zipCode || '우편번호 없음'}] ${ans.roadAddress} ${ans.detailAddress || ''}`;
                  } else {
                    ansStr = JSON.stringify(ans);
                  }
                } else if (Array.isArray(ans)) {
                  ansStr = ans.join(', ');
                } else {
                  ansStr = String(ans);
                }
              }
              return (
                <div key={q.id} className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                  <label className="block text-sm font-medium text-slate-800">{q.title}</label>
                  <div className="w-full p-4 bg-slate-50 border border-slate-200 rounded-xl font-medium text-slate-700 text-sm whitespace-pre-wrap text-left">
                    {ansStr}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  );
}
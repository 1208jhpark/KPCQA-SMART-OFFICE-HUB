/**
 * 부서 전체 이력 — 스코프는 발주 대장과 동일하되,
 * 정산완료 보관함 이관(isArchived) 후에도 apply에서 만든 건이 남습니다.
 * 쓰기는 order API를 사용합니다.
 */
export { dynamic } from '../order/route';
import { getDeptMasterRequestList } from '../order/route';

export async function GET() {
  return getDeptMasterRequestList({ includeArchived: true, leaf: 'history' });
}

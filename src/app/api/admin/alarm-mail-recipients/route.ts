import { NextResponse } from 'next/server';
import { authorizeAdminApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { buildAlarmMailRecipients } from '@/lib/alarm-mail-recipients';

export const dynamic = 'force-dynamic';

/** LV_1 — 알람 메일 설정 목록의 수신자 이름 */
export async function GET() {
  try {
    await authorizeAdminApi();
    const recipients = await buildAlarmMailRecipients();
    return NextResponse.json(
      { recipients },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Alarm mail recipients GET Error:', error);
    return NextResponse.json({ message: '수신자 조회 실패' }, { status: 500 });
  }
}

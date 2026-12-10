import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const token = request.cookies.get('token')?.value;

  // 구 QR/북마크(board) → 모바일 전용 공개 경로로 보냄 (로그인·허브 레이아웃 우회)
  if (
    pathname === '/asset/corp-card/dept/board' ||
    pathname === '/asset/corp-card/dept/board/' ||
    pathname === '/asset/corp-card/onsite' ||
    pathname === '/asset/corp-card/onsite/'
  ) {
    if (!token) {
      const url = request.nextUrl.clone();
      url.pathname = '/m/corp-card';
      return NextResponse.redirect(url);
    }
  }

  // 명함 시안(proof) — public URL 직접 접근 차단 (API /api/asset/businesscard/proof 만 허용)
  if (
    pathname.startsWith('/uploads/businesscard-proof') ||
    pathname.startsWith('/uploads/businesscard-proof/')
  ) {
    return new NextResponse('Not Found', { status: 404 });
  }

  // 1. 로그인·API·정적 자원·공개 경로는 인증 검사 제외
  if (
    pathname.startsWith('/login') ||
    pathname.startsWith('/api') ||
    pathname.startsWith('/equipment/verify') ||
    pathname.startsWith('/m/verify') ||
    pathname.startsWith('/m/corp-card') ||
    pathname.startsWith('/m/parking') ||
    pathname.startsWith('/m/supplies') ||
    pathname.startsWith('/survey/public') ||
    pathname.startsWith('/audit/public') ||
    pathname.startsWith('/asset/corp-card/onsite') ||
    pathname.includes('.') ||
    pathname.startsWith('/_next')
  ) {
    return NextResponse.next();
  }

  // 자체 가입 폐지 → 로그인으로
  if (pathname.startsWith('/signup')) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  // 2. 미로그인 → Hub 로그인으로 보내고, 원래 경로를 next로 보존
  if (!token) {
    const loginUrl = new URL('/login', request.url);
    const nextPath = `${pathname}${request.nextUrl.search || ''}`;
    if (nextPath && nextPath !== '/') {
      loginUrl.searchParams.set('next', nextPath);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|favicon\\.svg|favicon-.*\\.png|apple-icon\\.png|icon-.*\\.png).*)',
  ],
};

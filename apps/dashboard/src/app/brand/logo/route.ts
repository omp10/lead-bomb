import { NextResponse } from 'next/server';
import { apiUrl } from '@/lib/server/session';

/** The uploaded company logo. Public: the sign-in page shows it. */
export async function GET() {
  const r = await fetch(apiUrl('branding/logo'), { cache: 'no-store', signal: AbortSignal.timeout(5_000) }).catch(() => null);
  const type = r?.headers.get('content-type') ?? '';
  if (!r?.ok || !/^image\/(png|jpeg|webp)/.test(type)) return new NextResponse(null, { status: 404 });
  return new NextResponse(await r.arrayBuffer(), { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
}

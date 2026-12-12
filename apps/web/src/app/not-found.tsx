import Link from 'next/link';
export default function NotFound() {
  return <div className="grid min-h-[70vh] place-items-center p-8 text-center"><div><p className="eyebrow">404</p><h1 className="display mt-2 text-4xl">This page has moved on</h1><Link href="/" className="mt-6 inline-block rounded-xl bg-emerald-800 px-5 py-2.5 text-sm font-semibold text-white">Back to the store</Link></div></div>;
}

'use client';

import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import { BrandLogo } from '@/components/brand';
import { Button, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { BRIEF_FIELDS, type ProjectBriefData } from '@/lib/demos';

interface BriefLead {
  company: { name: string; city: string | null; country: string | null };
  projectBrief: { data: ProjectBriefData; updatedAt: string } | null;
}

/** The project brief on one clean page, to print or save as a PDF. Outside the app frame so only the brief prints. */
export default function BriefPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['lead', id], queryFn: () => api.get<BriefLead>(`leads/${id}`) });
  const name = q.data?.company.name;
  useEffect(() => {
    if (name) document.title = `Project brief - ${name}`; // becomes the PDF's file name
  }, [name]);
  if (q.isLoading) return <div className="p-8"><Spinner /></div>;
  if (q.error) return <div className="p-8"><ErrorBox error={q.error} /></div>;
  const { company, projectBrief: b } = q.data!;
  return (
    <div className="min-h-dvh bg-white text-neutral-900">
      <main className="mx-auto max-w-2xl p-8 print:p-0">
        <div className="mb-6 flex justify-end print:hidden">
          <Button variant="primary" onClick={() => window.print()} disabled={!b}>Print or save as PDF</Button>
        </div>
        <BrandLogo className="h-9" />
        <h1 className="mt-6 text-2xl font-bold">Project brief: {company.name}</h1>
        {!b ? (
          <p className="mt-4">There is no project brief for this lead yet.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-neutral-600">
              {[company.city, company.country].filter(Boolean).join(', ')}
              {company.city || company.country ? ' · ' : ''}
              {new Date(b.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
            <dl className="mt-6 space-y-4">
              {BRIEF_FIELDS.map((f) => {
                const v = b.data[f.key];
                return (
                  <div key={f.key} className="break-inside-avoid border-t border-neutral-200 pt-3">
                    <dt className="font-semibold">{f.label}</dt>
                    <dd className="mt-1 whitespace-pre-wrap">
                      {Array.isArray(v) && v.length ? <ul className="list-disc pl-5">{v.map((x) => <li key={x}>{x}</li>)}</ul> : !Array.isArray(v) && v ? v : <span className="text-neutral-500">To be confirmed</span>}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        )}
      </main>
    </div>
  );
}

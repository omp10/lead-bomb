'use client';

import { useParams } from 'next/navigation';
import { AuditView } from '@/components/audit-view';
import { PageHeader } from '@/components/ui';

export default function AuditPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <>
      <PageHeader title="Website audit" description="Measured in our own browser (no intrusive testing). Confirmed findings were measured; inferred ones are interpretations." />
      <AuditView auditId={id} />
    </>
  );
}

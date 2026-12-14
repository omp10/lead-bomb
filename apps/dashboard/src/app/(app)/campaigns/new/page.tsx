'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { CampaignForm, DEFAULT_CAMPAIGN } from '@/components/campaign-form';
import { PageHeader, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function NewCampaignPage() {
  const router = useRouter();
  const toast = useToast();
  const qc = useQueryClient();
  return (
    <>
      <PageHeader title="New campaign" description="Campaigns start as drafts. Activate one when you are ready for discovery to run." />
      <CampaignForm
        initial={DEFAULT_CAMPAIGN}
        submitLabel="Create campaign"
        onSubmit={async (v) => {
          try {
            const c = await api.post<{ id: string }>('campaigns', v);
            toast('Campaign created');
            qc.invalidateQueries({ queryKey: ['campaigns'] });
            router.push(`/campaigns/${c.id}`);
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      />
    </>
  );
}

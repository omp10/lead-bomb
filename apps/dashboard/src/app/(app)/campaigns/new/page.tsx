'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CampaignForm, DEFAULT_CAMPAIGN } from '@/components/campaign-form';
import { PageHeader, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useDesk, useRouter } from '@/lib/nav';

export default function NewCampaignPage() {
  const router = useRouter();
  const desk = useDesk();
  const toast = useToast();
  const qc = useQueryClient();
  return (
    <>
      <PageHeader title="New campaign" description="Campaigns start as drafts. Activate one when you are ready for discovery to run." />
      <CampaignForm
        initial={desk === 'india' ? DEFAULT_CAMPAIGN : { ...DEFAULT_CAMPAIGN, countries: [] }}
        submitLabel="Create campaign"
        onSubmit={async (v) => {
          if (desk === 'international' && !v.countries.length) return toast('Name at least one country', 'error');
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

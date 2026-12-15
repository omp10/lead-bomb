'use client';

import { createContext, type ReactNode, useContext } from 'react';

export interface Branding {
  name: string;
  logoUrl: string | null;
}
const Ctx = createContext<Branding>({ name: 'Sales', logoUrl: null });
export const BrandingProvider = ({ value, children }: { value: Branding; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export const useBranding = () => useContext(Ctx);

/**
 * Seed: roles + permissions, first admin, default settings, and the Appzeto catalogue
 * as verified on appzeto.com on 2026-12-12 (see docs/architecture.md §2).
 *
 * With SEED_COMPANY_NAME set, the catalogue is skipped and that company's profile is stored.
 *
 * Safe to run repeatedly: everything is an upsert keyed on a stable unique field.
 * Existing admin-edited offerings and settings are NOT overwritten.
 */
import path from 'node:path';
import { hash } from '@node-rs/argon2';
import { config as loadDotenv } from 'dotenv';
import { ALL_PERMISSIONS, COMPANY_DEFAULT, companyProfileSchema, DEFAULT_ROLES, senderDefaults, SETTINGS } from '@appzeto/shared';
import { createPrismaClient, type Prisma } from '../src';

loadDotenv({ path: path.resolve(__dirname, '../../../.env') });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set');
const prisma = createPrismaClient({ databaseUrl, maxConnections: 2 });

type OfferingSeed = Omit<Prisma.OfferingCreateInput, 'sortOrder'>;

const SITE = 'https://appzeto.com';

const OFFERINGS: OfferingSeed[] = [
  // ── Ready-made platforms (verified) ──
  {
    slug: 'appzeto-food',
    kind: 'PRODUCT',
    name: 'Appzeto Food',
    category: 'Ready-made platform',
    summary: 'Multi-restaurant food ordering and delivery platform with customer, restaurant, delivery partner and admin apps.',
    features: [
      'Customer app with multi-restaurant cart, filters and live order tracking',
      'Restaurant panel: accept/reject orders, menu, stock and branch management',
      'Delivery partner app with OTP delivery confirmation',
      'Admin panel: commission per restaurant, distance-based delivery fees, zones, reports',
      'Online, wallet and cash-on-delivery payments; coupons',
      'Complete source code and post-purchase support',
    ],
    targetIndustries: ['Restaurants', 'Cloud kitchens', 'Food delivery startups', 'Restaurant chains'],
    idealCustomerHints: [
      'Restaurant or chain relying only on third-party aggregators',
      'Startup planning a food delivery service in a city or region',
      'No online ordering on the website',
    ],
    websiteUrl: `${SITE}/appzeto-food`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-taxi',
    kind: 'PRODUCT',
    name: 'Appzeto Taxi',
    category: 'Ready-made platform',
    summary: 'Ride-hailing platform with rider, driver and admin apps. Marked "Arriving soon" on the website.',
    features: [
      'Rider app: place search, vehicle types with upfront fares, live tracking, SOS, scheduled rides',
      'Driver app: document upload, demand heatmap, earnings',
      'Admin: live fleet map, fares by vehicle/zone/demand, commission or subscription, promo codes, referrals',
    ],
    targetIndustries: ['Taxi operators', 'Ride-hailing startups', 'Fleet owners', 'Bike/auto taxi services'],
    idealCustomerHints: ['Local taxi or fleet operator taking bookings by phone', 'Startup planning a ride-hailing launch'],
    websiteUrl: `${SITE}/appzeto-taxi`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-quick-commerce',
    kind: 'PRODUCT',
    name: 'Appzeto Quick Commerce',
    category: 'Ready-made platform',
    summary: 'Grocery and daily-needs quick delivery platform with customer, store, delivery partner and admin apps.',
    features: [
      'Category browsing, search and one-tap reorder',
      'Delivery time shown at cart',
      'Store panel with stock, out-of-stock and offer management',
      'Minimum order values, delivery fees and a live order board',
    ],
    targetIndustries: ['Grocery stores', 'Supermarket chains', 'Quick commerce startups', 'Dark stores'],
    idealCustomerHints: ['Grocery chain without its own app', 'Business taking orders on WhatsApp or phone'],
    websiteUrl: `${SITE}/appzeto-quick-commerce`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-pharmacy',
    kind: 'PRODUCT',
    name: 'Appzeto Pharmacy',
    category: 'Ready-made platform',
    summary: 'Medicine delivery platform with prescription upload and checks, for customers, pharmacies, delivery partners and admin.',
    features: [
      'Prescription photo upload and pharmacy verification before acceptance',
      'Medicine search, reorder and refill reminders',
      'Stock and expiry tracking; pharmacy licence approval',
      'Zone and delivery fee settings',
    ],
    targetIndustries: ['Pharmacies', 'Pharmacy chains', 'Healthtech startups'],
    idealCustomerHints: ['Pharmacy chain without online ordering', 'Healthtech founder planning medicine delivery'],
    websiteUrl: `${SITE}/appzeto-pharmacy`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-services',
    kind: 'PRODUCT',
    name: 'Appzeto Services',
    category: 'Ready-made platform',
    summary: 'Home services marketplace (electricians, plumbers, cleaners, AC repair) with customer, expert and admin apps.',
    features: [
      'Upfront pricing per service and date/time slot booking',
      'Live expert tracking; pay online or after the job',
      'Expert app: accept, navigate, earnings',
      'Admin approves professionals and sets service prices',
    ],
    targetIndustries: ['Home services', 'Facility management', 'Cleaning companies', 'Repair services'],
    idealCustomerHints: ['Service company booking jobs by phone', 'Startup building a home-services marketplace'],
    websiteUrl: `${SITE}/appzeto-service-provider`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-hotels',
    kind: 'PRODUCT',
    name: 'Appzeto Hotels',
    category: 'Ready-made platform',
    summary: 'Hotel booking platform with guest app, hotel panel and admin panel.',
    features: [
      'Search by place and date; compare rooms and prices',
      'Book and pay online',
      'Hotel panel for rooms and amenities',
      'Admin hotel approval, commission per hotel, coupons',
    ],
    targetIndustries: ['Hotels', 'Hotel chains', 'Homestays', 'Travel startups'],
    idealCustomerHints: ['Hotel without direct online booking', 'Group relying on OTAs and paying high commission'],
    websiteUrl: `${SITE}/appzeto-hotel-booking`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'appzeto-all-in-one',
    kind: 'PRODUCT',
    name: 'Appzeto All-in-One',
    category: 'Ready-made platform',
    summary: 'Super app combining food, taxi, quick commerce, services and hotels in one customer app with partner apps and admin.',
    features: ['One customer app for multiple services', 'Partner apps per vertical', 'Single admin panel'],
    targetIndustries: ['Super-app startups', 'Regional multi-service platforms', 'Tourism and pilgrimage towns'],
    idealCustomerHints: ['Founder planning a city or regional super app', 'Business running several delivery verticals'],
    websiteUrl: `${SITE}/appzeto-all-in-one`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'ai-custom-projects',
    kind: 'PRODUCT',
    name: 'AI Custom Projects',
    category: 'Custom build',
    summary: 'Bespoke platforms designed and built when no ready-made product fits, using AI where it helps.',
    features: ['Chat assistants', 'Predictions from business data', 'Image understanding', 'Automated workflows'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Unique workflow not covered by a ready-made product', 'Interest in AI features'],
    websiteUrl: `${SITE}/ai-custom-projects`,
    verifiedOnWebsite: true,
  },

  // ── Services (verified) ──
  {
    slug: 'websites',
    kind: 'SERVICE',
    name: 'Websites',
    category: 'Development',
    summary: 'Custom responsive websites and web apps (MERN, Next.js) built for search, speed and easy updates.',
    features: ['Responsive design', 'SEO-ready', 'Fast loading', 'Forms and integrations', 'Web apps (MERN / Next.js)'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Outdated, slow or non-mobile-friendly website', 'No clear calls to action', 'Website redesign plans'],
    websiteUrl: `${SITE}/services/website`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'mobile-apps',
    kind: 'SERVICE',
    name: 'Mobile apps',
    category: 'Development',
    summary: 'Android and iOS apps from one codebase (Flutter / React Native), including backend and admin panel.',
    features: ['Cross-platform', 'Backend and admin panel', 'Payments and wallets', 'Maps and live tracking', 'Notifications'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['No mobile app', 'Poorly rated existing app', 'Planning an app launch'],
    websiteUrl: `${SITE}/services/mobile-application`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'ai-machine-learning',
    kind: 'SERVICE',
    name: 'AI and machine learning',
    category: 'Development',
    summary: 'Chat assistants, predictions, document reading, image understanding, recommendations and workflow automation.',
    features: ['Chat assistants', 'Predictions', 'Document/text reading', 'Image understanding', 'Recommendations', 'Workflow automation'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Manual repetitive processes', 'High support volume', 'Interest in AI automation'],
    websiteUrl: `${SITE}/services/ai-machine-learning`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'devops-cloud',
    kind: 'SERVICE',
    name: 'DevOps and cloud',
    category: 'Infrastructure',
    summary: 'Cloud setup, automated deployments, containers, monitoring, backups and cost control.',
    features: ['Cloud setup', 'CI/CD', 'Containers', 'Monitoring and alerts', 'Backups and recovery', 'Security and cost control'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Frequent downtime', 'Manual deployments', 'Rising cloud bills'],
    websiteUrl: `${SITE}/services/devops-cloud`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'blockchain',
    kind: 'SERVICE',
    name: 'Blockchain',
    category: 'Development',
    summary: 'Smart contracts, dApps, wallet integration, crypto payments, tokens and private ledgers — with honest advice when a normal database is better.',
    features: ['Smart contracts', 'Decentralised apps', 'Wallet integration', 'Crypto payments', 'Tokens', 'Private ledgers'],
    targetIndustries: ['Fintech', 'Web3 startups'],
    idealCustomerHints: ['Explicit blockchain/web3 requirement'],
    websiteUrl: `${SITE}/services/blockchain`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'maintenance-support',
    kind: 'SERVICE',
    name: 'Maintenance and support',
    category: 'Support',
    summary: 'Keeps websites and apps secure, updated and monitored.',
    features: ['Security updates', 'Performance monitoring', 'Bug fixes'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Outdated CMS/plugins', 'Broken pages or features', 'No in-house tech team'],
    websiteUrl: `${SITE}/services/maintenance`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'digital-marketing',
    kind: 'SERVICE',
    name: 'Digital marketing',
    category: 'Marketing',
    summary: 'Social media, paid ads and content with campaign tracking.',
    features: ['Social media', 'Paid ads', 'Content', 'Campaign tracking'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Weak or inactive social presence', 'New launch needing traction'],
    websiteUrl: `${SITE}/services/digital-marketing`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'seo',
    kind: 'SERVICE',
    name: 'SEO',
    category: 'Marketing',
    summary: 'Technical SEO fixes, better pages and genuine links.',
    features: ['Technical SEO', 'On-page improvements', 'Link building'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Missing titles/meta descriptions', 'Poor Lighthouse SEO score', 'Not indexed for key terms'],
    websiteUrl: `${SITE}/services/seo-services`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'logo-design',
    kind: 'SERVICE',
    name: 'Logo design',
    category: 'Design',
    summary: 'Logo design delivered in every file format a business needs.',
    features: ['Logo concepts', 'All file formats'],
    targetIndustries: ['Startups', 'New businesses'],
    idealCustomerHints: ['Low-quality or missing logo', 'Rebranding'],
    websiteUrl: `${SITE}/services/logo-design`,
    verifiedOnWebsite: true,
  },
  {
    slug: 'graphic-design',
    kind: 'SERVICE',
    name: 'Graphic design',
    category: 'Design',
    summary: 'Social posts, banners, brochures and app graphics.',
    features: ['Social media graphics', 'Banners', 'Brochures', 'App graphics'],
    targetIndustries: ['Any'],
    idealCustomerHints: ['Inconsistent visual branding'],
    websiteUrl: `${SITE}/services/graphic-design`,
    verifiedOnWebsite: true,
  },

  // ── From the brief, NOT confirmed on the website: inactive until an admin confirms ──
  {
    slug: 'ott-platform',
    kind: 'PRODUCT',
    name: 'OTT platform',
    category: 'Unverified',
    summary: 'Video/short-drama streaming apps with subscriptions. Not listed as an offering on appzeto.com; portfolio app "In Play" suggests capability. Admin must confirm before activating.',
    features: [],
    targetIndustries: ['Media', 'Entertainment', 'Content creators'],
    idealCustomerHints: [],
    isActive: false,
    verifiedOnWebsite: false,
  },
  {
    slug: 'ecommerce-platform',
    kind: 'PRODUCT',
    name: 'E-commerce platform',
    category: 'Unverified',
    summary: 'Multi-vendor e-commerce marketplace. Not listed as an offering on appzeto.com; portfolio app "Indian Kart" suggests capability. Admin must confirm before activating.',
    features: [],
    targetIndustries: ['Retail', 'D2C brands', 'Local marketplaces'],
    idealCustomerHints: [],
    isActive: false,
    verifiedOnWebsite: false,
  },
];

const CASE_STUDIES: { title: string; industry: string; summary: string; offeringSlug: string }[] = [
  { title: 'In Play', industry: 'OTT / short drama', summary: 'Short-drama and OTT streaming app with reels-style swipe and subscriptions. 1.5 lakh+ downloads (per appzeto.com).', offeringSlug: 'ott-platform' },
  { title: 'Abhi Karo', industry: 'Super app / pilgrimage', summary: 'Multi-service app for residents and pilgrims: restaurant delivery, cab rides and hotel bookings. 10k+ downloads (per appzeto.com).', offeringSlug: 'appzeto-all-in-one' },
  { title: 'Tiranga Cab', industry: 'Taxi', summary: 'Ride-hailing app with dispatch, live ETA, heatmaps, automatic fares, wallet and cash. 10k+ downloads (per appzeto.com).', offeringSlug: 'appzeto-taxi' },
  { title: 'Foodywing', industry: 'Food + quick commerce', summary: 'Multi-restaurant ordering and grocery delivery with zone-based dispatch. 10k+ downloads (per appzeto.com).', offeringSlug: 'appzeto-food' },
  { title: 'Indian Kart', industry: 'E-commerce', summary: 'Hyperlocal multi-vendor marketplace for local shops. 5k+ downloads (per appzeto.com).', offeringSlug: 'ecommerce-platform' },
  { title: 'Tuggo', industry: 'Food delivery', summary: 'Cloud-kitchen and multi-restaurant delivery with kitchen display panels and live rider map. 10k+ downloads (per appzeto.com).', offeringSlug: 'appzeto-food' },
];

async function seedRbac() {
  for (const key of ALL_PERMISSIONS) {
    await prisma.permission.upsert({ where: { key }, update: {}, create: { key } });
  }
  const permissions = await prisma.permission.findMany();
  const idByKey = new Map(permissions.map((p) => [p.key, p.id]));

  for (const [key, role] of Object.entries(DEFAULT_ROLES)) {
    const saved = await prisma.role.upsert({
      where: { key },
      update: {},
      create: { key, name: role.name, description: role.description, isSystem: true },
    });
    // System roles get any permissions added in newer code versions; nothing is removed.
    await prisma.rolePermission.createMany({
      data: role.permissions.map((p) => ({ roleId: saved.id, permissionId: idByKey.get(p)! })),
      skipDuplicates: true,
    });
  }
}

async function seedAdmin() {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn('SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set: skipping admin user.');
    return;
  }
  if (password.length < 12) throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters');
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Admin ${email} already exists: password left unchanged.`);
    return;
  }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: 'admin' } });
  await prisma.user.create({
    data: { email, name: 'Administrator', passwordHash: await hash(password), roleId: role.id },
  });
  console.log(`Created admin ${email}.`);
}

/** SEED_COMPANY_NAME set = an install for another company: its own profile, no Appzeto products or agents. */
function newCompany() {
  const name = process.env.SEED_COMPANY_NAME?.trim();
  if (!name || name.toLowerCase() === COMPANY_DEFAULT.name.toLowerCase()) return null;
  const profile = companyProfileSchema.parse({
    name,
    about: process.env.SEED_COMPANY_ABOUT?.trim(),
    website: process.env.SEED_COMPANY_WEBSITE?.trim() || null,
    basedIn: 'India',
    logoUrl: null,
  });
  return { profile, sender: senderDefaults(name, process.env.SEED_COMPANY_LEGAL_NAME, process.env.SEED_COMPANY_ADDRESS) };
}

async function seedCompany() {
  const c = newCompany();
  if (!c) return;
  const policy = { ...SETTINGS['outreach.policy'].default, ...c.sender };
  const values: [string, Prisma.InputJsonValue][] = [['company.profile', c.profile], ['company.starterContent', false], ['outreach.policy', policy]];
  for (const [key, value] of values) await prisma.systemSetting.upsert({ where: { key }, update: {}, create: { key, value } });
}

async function seedSettings() {
  for (const [key, def] of Object.entries(SETTINGS)) {
    await prisma.systemSetting.upsert({
      where: { key },
      update: {},
      create: { key, value: def.default as Prisma.InputJsonValue },
    });
  }
}

async function seedCatalogue() {
  for (const [i, offering] of OFFERINGS.entries()) {
    await prisma.offering.upsert({
      where: { slug: offering.slug },
      update: {}, // never overwrite admin edits
      create: { ...offering, sortOrder: i },
    });
  }
  for (const cs of CASE_STUDIES) {
    const offering = await prisma.offering.findUnique({ where: { slug: cs.offeringSlug } });
    const exists = await prisma.caseStudy.findFirst({ where: { title: cs.title } });
    if (exists) continue;
    await prisma.caseStudy.create({
      data: {
        title: cs.title,
        industry: cs.industry,
        summary: cs.summary,
        offeringId: offering?.id,
        url: `${SITE}/projects`,
        isApproved: false, // marketing must approve before the AI may cite it
      },
    });
  }
}

async function main() {
  await seedRbac();
  await seedAdmin();
  await seedCompany(); // before the defaults, which never overwrite
  await seedSettings();
  const starter = await prisma.systemSetting.findUnique({ where: { key: 'company.starterContent' } });
  if (starter?.value !== false) await seedCatalogue();
  const [offerings, roles] = await Promise.all([prisma.offering.count(), prisma.role.count()]);
  console.log(`Seed complete: ${roles} roles, ${offerings} offerings.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

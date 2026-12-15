/**
 * Default playbooks for the vertical sales agents. They are inserted once when missing
 * (never overwriting edits made in the dashboard) and are plain data: adding a vertical
 * is adding an entry here or creating one in the dashboard.
 */

export interface SalesAgentPlaybook {
  key: string;
  name: string;
  description: string;
  enabledIndia: boolean;
  enabledInternational: boolean;
  targetProfile: string;
  industries: string[];
  searchQueries: string[];
  buyingSignals: string[];
  disqualifiers: string[];
  openingAngle: string;
  painPoints: string[];
  qualifyingQuestions: string[];
  objections: string[];
  tone: string | null;
  offeringSlugs: string[];
  sortOrder: number;
}

export const DEFAULT_SALES_AGENTS: SalesAgentPlaybook[] = [
  {
    key: 'food',
    name: 'Food agent',
    description: 'Restaurants, cloud kitchens and food brands that should own their ordering instead of paying aggregator commission.',
    enabledIndia: true,
    enabledInternational: true,
    targetProfile: 'Restaurants, cloud kitchens, cafes, bakeries, sweet shops and caterers with steady order volume, ideally 2+ outlets or busy on Swiggy/Zomato/Talabat/Uber Eats, and an owner who decides quickly.',
    industries: ['restaurant', 'cloud kitchen', 'cafe', 'bakery', 'sweet shop', 'caterer', 'restaurant chain'],
    searchQueries: ['restaurants in {city}', 'cloud kitchen {city}', 'restaurant chain {city} new outlet', 'bakery {city}', 'caterers {city}', '{city} restaurant opening soon'],
    buyingSignals: ['Takes orders by phone or WhatsApp', 'Listed on Swiggy/Zomato but no own ordering app or online menu', 'Opening a new outlet or franchise', 'Many reviews (busy) but slow or outdated website', 'Hiring delivery staff'],
    disqualifiers: ['Single street stall with no phone or listing', 'Already has its own ordering app', 'Part of a large national chain whose tech is run centrally'],
    openingAngle: 'Aggregators take 20-30% of every order; their own ordering app and website keep that margin and the customer data.',
    painPoints: ['Aggregator commission on every order', 'No direct relationship with repeat customers', 'Phone/WhatsApp orders get missed at peak time', 'No loyalty or offers they control'],
    qualifyingQuestions: ['How many orders a day do you get, and what share comes through Swiggy/Zomato?', 'How many outlets do you run, or plan to open this year?', 'Do you deliver yourselves or only through aggregators?', 'Who decides on technology for the business?'],
    objections: ['We are happy with Swiggy/Zomato => Keep them for discovery; the app moves repeat customers to direct orders where you keep the margin.', 'Too expensive => The app usually pays for itself from saved commission on repeat orders; share the approved price range only.', 'Customers will not download an app => Ordering also works on a website and WhatsApp link, no download needed.'],
    tone: 'Warm, practical, owner-to-owner. Short sentences. Talk about orders and margin, not technology.',
    offeringSlugs: ['appzeto-food', 'mobile-apps', 'websites', 'digital-marketing'],
    sortOrder: 10,
  },
  {
    key: 'quick_commerce',
    name: 'Quick commerce agent',
    description: 'Grocery, kirana, pharmacy and D2C businesses that want fast local delivery with their own app.',
    enabledIndia: true,
    enabledInternational: false,
    targetProfile: 'Supermarkets, grocery and kirana chains, pharmacies, organic/dairy stores and D2C brands that deliver locally or want to; owners who see Blinkit/Zepto/Instamart taking their customers.',
    industries: ['supermarket', 'grocery store', 'pharmacy', 'dairy store', 'organic store', 'convenience store'],
    searchQueries: ['supermarket {city}', 'grocery store home delivery {city}', 'pharmacy home delivery {city}', 'organic store {city}', '{city} dark store', 'dairy delivery {city}'],
    buyingSignals: ['Offers home delivery by phone or WhatsApp', 'Multiple branches', 'Listed on aggregators with high fees', 'Customers asking online for delivery', 'New store opening'],
    disqualifiers: ['Single small shop with no delivery and no phone', 'National chain with its own app'],
    openingAngle: 'Customers now expect 10-30 minute delivery; their own app lets them compete with Blinkit and Zepto in their area without giving away margin.',
    painPoints: ['Losing regular customers to quick-commerce apps', 'WhatsApp orders are hard to track and bill', 'No inventory-aware online catalogue', 'Delivery riders hard to coordinate'],
    qualifyingQuestions: ['Do you deliver today, and how do customers order?', 'Roughly how many products and branches do you have?', 'Do you have your own delivery staff?', 'Who would decide on an app for the store?'],
    objections: ['Blinkit is too big to compete with => Local stores win on trust, range and credit; the app gives them the same convenience.', 'We do not have riders => The app supports your own staff or third-party delivery partners.'],
    tone: 'Respectful and simple, business owner focus. Hinglish welcome if they use it.',
    offeringSlugs: ['appzeto-quick-commerce', 'appzeto-pharmacy', 'mobile-apps'],
    sortOrder: 20,
  },
  {
    key: 'taxi_mobility',
    name: 'Taxi and mobility agent',
    description: 'Taxi operators, travel agencies, rentals and fleet owners who still take bookings by phone.',
    enabledIndia: true,
    enabledInternational: false,
    targetProfile: 'Taxi and cab operators, tour and travel agencies, car/bike rentals, airport transfer services, ambulance and logistics fleet owners with 5+ vehicles.',
    industries: ['taxi service', 'travel agency', 'car rental', 'bike rental', 'tour operator', 'logistics company'],
    searchQueries: ['taxi service {city}', 'cab booking {city}', 'car rental {city}', 'tour and travels {city}', 'airport taxi {city}', 'bike rental {city}'],
    buyingSignals: ['Bookings only by phone or WhatsApp', 'Fleet of several vehicles', 'Airport or outstation service', 'Driver recruitment ads', 'No online booking on website'],
    disqualifiers: ['Single driver', 'Large aggregator franchise'],
    openingAngle: 'Their own booking app with live tracking takes phone bookings off the owner and competes with Ola/Uber on trust and price.',
    painPoints: ['Missed calls are missed bookings', 'No live tracking for customers', 'Driver allocation done manually', 'Aggregators take commission and own the customer'],
    qualifyingQuestions: ['How many vehicles and drivers do you run?', 'How do customers book today?', 'Mostly local rides, airport or outstation?', 'Who handles the business decisions?'],
    objections: ['Customers use Ola/Uber => Corporate, airport and repeat customers prefer a trusted local operator with an app.', 'Drivers are not tech savvy => The driver app is built for simple use in local languages.'],
    tone: 'Direct and practical.',
    offeringSlugs: ['appzeto-taxi', 'mobile-apps', 'websites'],
    sortOrder: 30,
  },
  {
    key: 'ecommerce',
    name: 'E-commerce agent',
    description: 'Online sellers, Instagram shops and D2C brands whose store or site is losing buyers.',
    enabledIndia: true,
    enabledInternational: true,
    targetProfile: 'D2C brands, Instagram sellers, boutiques and retailers selling online through slow, outdated or marketplace-only stores; fashion, beauty, home, gifts, electronics accessories.',
    industries: ['clothing store', 'boutique', 'cosmetics store', 'furniture store', 'gift shop', 'jewellery store', 'electronics store'],
    searchQueries: ['boutique {city}', 'online clothing store {city}', 'jewellery store {city}', 'furniture showroom {city}', 'D2C brand {city} launch', 'cosmetics store {city}'],
    buyingSignals: ['Sells through Instagram DMs or WhatsApp', 'Website slow or not mobile-friendly (from our audit)', 'Marketplace-only (Amazon/Flipkart/Meesho) with no own store', 'Launching a new collection or brand'],
    disqualifiers: ['Well-built modern store with good audit scores', 'Large enterprise retailer'],
    openingAngle: 'Their site loses buyers on mobile (quote the measured load time); a fast store and app converts the traffic they already pay for.',
    painPoints: ['Slow mobile site loses buyers', 'Orders taken in DMs get lost', 'Marketplace fees and no customer data', 'Low repeat purchases'],
    qualifyingQuestions: ['Where do most of your sales come from today?', 'Roughly how many orders a month?', 'What platform is your store on?', 'Who decides on the website and marketing?'],
    objections: ['We already have a website => Our audit shows what it costs them in speed; offer a free improvement plan.', 'Marketplaces work fine => Own store keeps margin and customers; marketplaces stay for reach.'],
    tone: 'Confident, numbers-first, friendly.',
    offeringSlugs: ['websites', 'mobile-apps', 'seo', 'digital-marketing', 'ecommerce-platform'],
    sortOrder: 40,
  },
  {
    key: 'services',
    name: 'Services agent',
    description: 'Salons, clinics, gyms, coaching and home services that run on phone bookings.',
    enabledIndia: true,
    enabledInternational: true,
    targetProfile: 'Salons, spas, clinics, dentists, gyms, coaching institutes, hotels and home-service businesses that take appointments by phone and lose clients to no-shows or poor visibility online.',
    industries: ['beauty salon', 'spa', 'dental clinic', 'medical clinic', 'gym', 'coaching institute', 'home services', 'hotel'],
    searchQueries: ['salon {city}', 'dental clinic {city}', 'gym {city}', 'coaching classes {city}', 'home cleaning service {city}', 'hotel {city}'],
    buyingSignals: ['Appointments only by phone', 'Several branches', 'Many reviews but weak website', 'Not ranking on Google for their own service'],
    disqualifiers: ['Hospital chains and franchises with central IT', 'Already using a modern booking app'],
    openingAngle: 'Online booking with WhatsApp reminders fills empty slots and cuts no-shows, without more front-desk work.',
    painPoints: ['No-shows and empty slots', 'Front desk busy on phone', 'Hard to find on Google', 'No repeat-visit reminders'],
    qualifyingQuestions: ['How do clients book today?', 'How many branches and staff?', 'How often do no-shows happen?', 'Who decides on software for the business?'],
    objections: ['Clients prefer calling => They can still call; online booking catches the ones who do not.'],
    tone: 'Polite and professional.',
    offeringSlugs: ['appzeto-services', 'appzeto-hotels', 'websites', 'seo'],
    sortOrder: 50,
  },
  {
    key: 'custom_projects',
    name: 'Custom projects agent',
    description: 'Startups and businesses with their own app or AI idea; collects requirements and books a scoping call.',
    enabledIndia: true,
    enabledInternational: true,
    targetProfile: 'Funded or bootstrapped startups, SMEs digitising operations, and anyone asking for app, website, AI or software development that does not fit a ready product.',
    industries: ['manufacturer', 'wholesale distributor', 'logistics company', 'school', 'hospital', 'real estate developer'],
    searchQueries: ['manufacturing company {city}', 'wholesale distributor {city}', 'real estate developer {city}', 'logistics company {city}', 'private school {city}', 'hospital {city}'],
    buyingSignals: ['Raised funding recently', 'Hiring app or software developers', 'Asking for an app/website/AI developer', 'Launching a new product or platform'],
    disqualifiers: ['Competitor: IT, software, app or web development company, or digital agency', 'Startup incubator, investor or business consultant', 'Large enterprise with in-house engineering and no outsourcing signal', 'Student or hobby project with no budget'],
    openingAngle: 'Ready-made modules and an experienced team get their product live in weeks instead of months; start with a short scoping call.',
    painPoints: ['Hiring in-house developers is slow and costly', 'Past freelancer projects stalled', 'Unclear scope and budget', 'Need to launch before a deadline'],
    qualifyingQuestions: ['What do you want to build and who will use it?', 'Which must-have features for the first version?', 'Android, iOS, web, or all?', 'Any reference apps you like?', 'What is your budget range and target launch date?', 'Who else is involved in the decision?'],
    objections: ['We need a fixed price first => A scoping call gives a written estimate; share only the approved ranges before that.'],
    tone: 'Consultative; ask one question at a time and summarise back.',
    offeringSlugs: ['ai-custom-projects', 'mobile-apps', 'websites', 'ai-machine-learning'],
    sortOrder: 60,
  },
];

/** "Too expensive => answer" pairs, ignoring malformed lines. */
export function parseObjections(lines: string[]) {
  return lines.map((l) => l.split('=>')).filter((p) => p.length === 2 && p[0]!.trim() && p[1]!.trim()).map(([q, a]) => ({ objection: q!.trim(), answer: a!.trim() }));
}

/** Fills {city} / {country} in a playbook's search templates for each campaign place. */
export function playbookQueries(templates: string[], places: { city?: string | null; country?: string | null }[]) {
  const out: string[] = [];
  for (const t of templates) {
    for (const p of places.length ? places : [{}]) {
      const q = t.replaceAll('{city}', p.city ?? p.country ?? '').replaceAll('{country}', p.country ?? '').replace(/\s+/g, ' ').trim();
      if (q && !out.includes(q)) out.push(q);
    }
  }
  return out;
}

/** Compact playbook text for prompts: plain lines, no markup. */
export function playbookBrief(a: Pick<SalesAgentPlaybook, 'name' | 'targetProfile' | 'openingAngle' | 'painPoints' | 'buyingSignals' | 'disqualifiers' | 'qualifyingQuestions' | 'objections' | 'tone'>, parts: ('target' | 'signals' | 'pitch' | 'questions' | 'objections')[]) {
  const lines = [`Sales playbook: ${a.name}`];
  if (parts.includes('target')) lines.push(`Ideal customer: ${a.targetProfile}`);
  if (parts.includes('signals')) {
    if (a.buyingSignals.length) lines.push(`Buying signals: ${a.buyingSignals.join('; ')}`);
    if (a.disqualifiers.length) lines.push(`Not a fit: ${a.disqualifiers.join('; ')}`);
  }
  if (parts.includes('pitch')) {
    lines.push(`Opening angle: ${a.openingAngle}`);
    if (a.painPoints.length) lines.push(`Pain points to speak to: ${a.painPoints.join('; ')}`);
    if (a.tone) lines.push(`Tone: ${a.tone}`);
  }
  if (parts.includes('questions') && a.qualifyingQuestions.length) lines.push(`Qualifying questions (ask at most one per message, only ones not yet answered): ${a.qualifyingQuestions.join(' | ')}`);
  if (parts.includes('objections')) {
    const o = parseObjections(a.objections);
    if (o.length) lines.push(`Approved objection answers: ${o.map((x) => `"${x.objection}" -> ${x.answer}`).join(' | ')}`);
  }
  return lines.join('\n');
}

/**
 * The cities to search now: those never searched first, then the ones that waited longest.
 * `recent` is the text of earlier searches, newest first. `seed` starts each campaign at a
 * different point in the list, so agents sharing a list spread over the country.
 */
export function nextCities(cities: string[], recent: string[], n: number, seed = ''): string[] {
  const start = cities.length ? [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % cities.length : 0;
  const past = recent.map((t) => t.toLowerCase());
  return [...cities.slice(start), ...cities.slice(0, start)]
    .map((city) => ({ city, last: past.findIndex((t) => t.includes(city.toLowerCase())) }))
    .sort((a, b) => (a.last === -1 ? Infinity : a.last) === (b.last === -1 ? Infinity : b.last) ? 0 : (b.last === -1 ? Infinity : b.last) - (a.last === -1 ? Infinity : a.last))
    .slice(0, n)
    .map((x) => x.city);
}

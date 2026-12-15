import { formatSlotList, type Interval } from './meetings';

/**
 * Sentences our code adds to a message (meeting times, confirmations, the AI notice), in the
 * language of the chat. Arabic has its own version; every other language gets English.
 */
export interface FixedText {
  aiNotice(company: string): string;
  slots(slots: Interval[], timeZone: string): string;
  offerCall(name?: string): string;
  slotGone(why: string): string;
  booked(name: string | undefined, moved: boolean, when: string): string;
  meetLink(url: string): string;
  invite(email: string): string;
  changeTime: string;
  reminder(tomorrow: boolean, when: string): string;
  cancelled(when: string): string;
}

const en: FixedText = {
  aiNotice: (company) => `Hi! I'm ${company}'s AI assistant (a person can join any time). `,
  slots: (slots, tz) => `Here are a few times that work for us (${tz.replace('_', ' ')} time):\n${formatSlotList(slots, tz)}\n\nReply with the number that suits you, or suggest another time.`,
  offerCall: (name) => `Hi${name ? ` ${name}` : ''}, happy to set up a short call.`,
  slotGone: (why) => `Sorry, ${why}. Here are the next available times.`,
  booked: (name, moved, when) => `${name ? `Thanks ${name}! ` : 'Thanks! '}${moved ? 'Your call has been moved to' : 'You’re booked for'} ${when}.`,
  meetLink: (url) => `Join with Google Meet: ${url}`,
  invite: (email) => `A calendar invite is on its way to ${email}.`,
  changeTime: 'If you need to change the time, just reply here.',
  reminder: (tomorrow, when) => `A quick reminder of our call ${tomorrow ? 'tomorrow' : 'soon'}: ${when}.`,
  cancelled: (when) => `We have had to cancel our call on ${when}. Sorry for the inconvenience. Reply here and we will find a new time.`,
};

const ar: FixedText = {
  aiNotice: (company) => `مرحباً! أنا المساعد الذكي لدى ${company}، ويمكن لأحد أفراد الفريق الانضمام في أي وقت.\n`,
  slots: (slots, tz) => `هذه بعض المواعيد المتاحة لدينا (بتوقيت ${tz.replace('_', ' ')}):\n${formatSlotList(slots, tz, 'ar')}\n\nأرسل رقم الموعد المناسب لك، أو اقترح موعداً آخر.`,
  offerCall: (name) => `مرحباً${name ? ` ${name}` : ''}، يسعدنا ترتيب مكالمة قصيرة.`,
  slotGone: () => 'نعتذر، لم يعد هذا الموعد متاحاً. هذه أقرب المواعيد المتاحة.',
  booked: (name, moved, when) => `${name ? `شكراً ${name}! ` : 'شكراً! '}${moved ? 'تم نقل المكالمة إلى' : 'تم تأكيد موعدك في'} ${when}.`,
  meetLink: (url) => `رابط الاجتماع عبر Google Meet: ${url}`,
  invite: (email) => `سنرسل دعوة التقويم إلى ${email}.`,
  changeTime: 'إذا أردت تغيير الموعد، يكفي أن ترد هنا.',
  reminder: (tomorrow, when) => `تذكير بموعد مكالمتنا ${tomorrow ? 'غداً' : 'قريباً'}: ${when}.`,
  cancelled: (when) => `اضطررنا إلى إلغاء مكالمتنا في ${when}. نعتذر عن ذلك. يمكنك الرد هنا لنحدد موعداً جديداً.`,
};

export const fixedText = (language: string | null | undefined): FixedText => (language === 'ar' ? ar : en);

-- Website chat
ALTER TYPE "EnquirySource" ADD VALUE 'WEBCHAT';
ALTER TYPE "IntegrationProvider" ADD VALUE 'WEBCHAT';
-- Arabic buying signals for installations whose settings were saved before they existed
UPDATE "SystemSetting" SET "value" = "value" || jsonb_build_object(
  'ultra', COALESCE("value"->'ultra', '[]'::jsonb) || '["عرض سعر","عرض السعر","عرض اسعار","ارسل الفاتورة","متى يمكننا البدء","متى نبدأ","متى تبدأون","جاهزون للبدء","جاهز للبدء","لنبدأ","كيف ادفع","كيف ندفع","طريقة الدفع","الدفعة الاولى","ميزانيتي","ميزانيتنا","السعر النهائي","افضل سعر","اتصل بي الان","اتصل بي اليوم","اتصل بي","اتصلوا بي","بشكل عاجل"]'::jsonb,
  'hot', COALESCE("value"->'hot', '[]'::jsonb) || '["مهتم","مهتمة","مهتمون","اريد تفاصيل","تفاصيل اكثر","مزيد من التفاصيل","السعر","سعر","الاسعار","اسعار","كم التكلفة","التكلفة","كم يكلف","عرض تجريبي","ديمو","المميزات","اجتماع","موعد"]'::jsonb,
  'budget', COALESCE("value"->'budget', '[]'::jsonb) || '["ميزانية","الميزانية","ميزانيتي","ميزانيتنا","السعر","سعر","الاسعار","التكلفة","درهم","ريال","دينار"]'::jsonb,
  'urgency', COALESCE("value"->'urgency', '[]'::jsonb) || '["عاجل","بشكل عاجل","اليوم","غدا","هذا الاسبوع","فورا","باسرع وقت","الان"]'::jsonb
) WHERE "key" = 'conversation.signals' AND jsonb_typeof("value") = 'object' AND NOT ("value"->'ultra' @> '["عرض سعر"]'::jsonb);

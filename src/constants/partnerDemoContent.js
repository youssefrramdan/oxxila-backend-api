// src/constants/partnerDemoContent.js — the campaigns, challenges and words src/scripts/partnerDemo.js writes.
// Campaigns and challenges are the starter content: real, open to every partner, and the team's to edit.
// The `sampleOnly` campaigns are seen only by the partner with sample data and go away with it. `sun`, `cleanser`, `cream`,
// `acne` and `serum` are product keys the script turns into ids.
const d = (ar, en) => ({ ar, en });

export const CAMPAIGNS = {
  sunscreen: {
    kind: 'content', status: 'open', places: 10,
    titleAr: 'ريل روتين الواقي الشمسي', titleEn: 'Sunscreen routine reel',
    goalAr: 'الناس تعرف إن الواقي آخر خطوة في روتين الصبح، كل يوم', goalEn: 'Show that sunscreen is the last morning step, every day',
    descAr: 'ريل من روتينك الصبح، والواقي الشمسي آخر خطوة فيه. ورّينا القوام على إيدك وشكله على وشك بعد دقيقة. بنبعتلك المنتج قبل ما تصوّر.',
    descEn: 'A reel of your morning routine with the sunscreen as the last step. Show the texture on your hand and how it looks on your face after a minute. We send you the product first.',
    dos: [d('صوّر في نور طبيعي جنب شباك', 'Film in natural light near a window'), d('ورّي الكمية: صباعين للوش والرقبة', 'Show the amount: two fingers for face and neck'), d('اكتب كودك في الكابشن وأول كومنت', 'Put your code in the caption and the first comment')],
    donts: [d('ماتقولش إنه بيعالج أو بيشيل البقع', "Don't say it treats or removes dark spots"), d('ماتستخدمش فلتر بيغيّر شكل البشرة', "Don't use a filter that changes your skin")],
    content: { types: ['reel'], count: 1, minSeconds: 20, maxSeconds: 60, tag: '@oxxila.pharma', adLabel: true, deliverDays: 7 },
    reward: { cash: 400, bundle: ['sun'] },
  },
  routine: {
    kind: 'content', status: 'open', places: 8,
    titleAr: 'روتين 14 يوم: قبل وبعد', titleEn: '14-day routine: before and after',
    goalAr: 'رحلة حقيقية مع الروتين، من أول يوم لآخر يوم', goalEn: 'A real journey with the routine, from the first day to the last',
    descAr: 'هتمشي على الغسول والسيروم والكريم 14 يوم، وتصوّر أول يوم وآخر يوم بنفس المكان ونفس النور. احكي اللي لاحظته بصراحة.',
    descEn: 'Follow the cleanser, serum and cream for 14 days, and film the first and last day in the same place and light. Tell what you noticed, honestly.',
    dos: [d('نفس المكان والنور في الصورتين', 'Same place and light in both shots'), d('احكي روتينك خطوة بخطوة', 'Walk through your routine step by step')],
    donts: [d('ماتعدّلش الصور', "Don't edit the photos"), d('ماتوعدش بنتيجة لكل الناس', "Don't promise everyone the same result")],
    content: { types: ['reel', 'post'], count: 1, minSeconds: 30, maxSeconds: 90, tag: '@oxxila.pharma', adLabel: true, deliverDays: 21 },
    reward: { cash: 600, bundle: ['cleanser', 'serum', 'cream'] },
  },
  serumSales: {
    kind: 'sales', status: 'open', places: 20,
    titleAr: 'تحدي مبيعات سيروم النياسيناميد', titleEn: 'Niacinamide serum sales challenge',
    goalAr: '15 طلب بكودك في 14 يوم', goalEn: '15 orders with your code in 14 days',
    descAr: 'احكي عن السيروم بطريقتك وابعت لينكك. أول ما 15 طلب بكودك يوصلوا في 14 يوم، تاخد 500 جنيه فوق عمولتك.',
    descEn: 'Talk about the serum your own way and send your link. Once 15 orders with your code arrive within 14 days, you get 500 EGP on top of your commission.',
    dos: [d('استخدم لينك مختلف لكل مكان عشان تعرف طلباتك جاية منين', 'Use a different link for each place to see where orders come from')],
    donts: [d('ماتعملش إعلان مدفوع باسم أوكسيلا', "Don't run paid ads under the Oxxila name")],
    sales: { metric: 'orders', target: 15, days: 14 },
    reward: { cash: 500, bundle: [] },
  },
  cleanserBoost: {
    kind: 'boost', status: 'running', places: null,
    titleAr: 'عمولة زيادة على الغسول', titleEn: 'Extra commission on the cleanser',
    goalAr: '5% زيادة على كل غسول يتباع بكودك', goalEn: '5% extra on every cleanser sold with your code',
    descAr: 'كل طلب بكودك فيه غسول أوكسيلا، عمولتك على الغسول بتزيد 5%. مش محتاج تقدّم، بتتحسب لوحدها.',
    descEn: 'On every order with your code that has the Oxxila cleanser, your commission on the cleanser goes up by 5%. Nothing to apply for, it counts by itself.',
    boost: { products: ['cleanser'], extraRate: 5, budget: null },
    reward: { cash: 0, bundle: [] },
  },
  acneReel: {
    sampleOnly: true, kind: 'content', status: 'running', places: 10,
    titleAr: 'روتين البشرة الدهنية في ريل', titleEn: 'An oily-skin routine in one reel',
    goalAr: 'روتين بسيط يناسب البشرة الدهنية', goalEn: 'A simple routine that suits oily skin',
    descAr: 'ريل قصير لروتينك مع كريم البشرة الدهنية. ورّينا القوام وإزاي بتستخدمه.', descEn: 'A short reel of your routine with the acne-prone skin cream. Show the texture and how you use it.',
    dos: [d('صوّر في نور طبيعي جنب شباك', 'Film in natural light near a window'), d('اكتب كودك في الكابشن وأول كومنت', 'Put your code in the caption and the first comment')],
    donts: [d('ماتقولش إنه بيعالج الحبوب', "Don't say it treats acne")],
    content: { types: ['reel'], count: 1, minSeconds: 20, maxSeconds: 60, tag: '@oxxila.pharma', adLabel: true, deliverDays: 7 },
    reward: { cash: 400, bundle: ['acne'] },
  },
  nightInvite: {
    sampleOnly: true, kind: 'content', status: 'open', places: 6,
    titleAr: 'روتين بالليل في 3 خطوات', titleEn: 'A night routine in 3 steps',
    goalAr: 'روتين سهل الناس تقدر تلتزم بيه', goalEn: 'An easy routine people can keep',
    descAr: 'ورّينا روتينك قبل النوم: غسول، سيروم، وكريم. خطوة بخطوة وبهدوء.', descEn: 'Show your routine before bed: cleanser, serum and cream, step by step.',
    dos: [d('احكي روتينك خطوة بخطوة', 'Walk through your routine step by step')],
    donts: [d('ماتوعدش بنتيجة لكل الناس', "Don't promise everyone the same result")],
    content: { types: ['reel', 'post'], count: 1, minSeconds: 20, maxSeconds: 90, tag: '@oxxila.pharma', adLabel: true, deliverDays: 14 },
    reward: { cash: 500, bundle: ['cleanser', 'serum'] },
  },
  creamDone: {
    sampleOnly: true, kind: 'content', status: 'done', places: 6,
    titleAr: 'أول تجربة لكريم الترطيب', titleEn: 'First try of the hydrating cream',
    goalAr: 'رأيك الصريح بعد أسبوع', goalEn: 'Your honest opinion after a week',
    descAr: 'جرّب الكريم أسبوع واحكي رأيك في ريل قصير.', descEn: 'Try the cream for a week and tell us what you think in a short reel.',
    content: { types: ['reel'], count: 1, minSeconds: 15, maxSeconds: 60, tag: '@oxxila.pharma', adLabel: true, deliverDays: 10 },
    reward: { cash: 300, bundle: ['cream'] },
  },
};

const cash = (target, value) => ({ target, rewardType: 'cash', value });
const DELIVERED_RULE = d('الجايزة بتنزل لما الطلبات توصل للعملاء', 'The prize is added once the orders reach the customers');
export const CHALLENGES = {
  daily: {
    period: 'day', metric: 'orders', levels: [{ target: 2, rewardType: 'points', value: 50 }],
    nameAr: 'طلبين في اليوم', nameEn: 'Two orders a day', descAr: 'طلبين بكودك في نفس اليوم، و50 نقطة في رصيدك.', descEn: 'Two orders with your code on the same day for 50 points.',
    rules: [d('بيبدأ من جديد كل يوم الساعة 12 بالليل', 'Starts again every day at midnight'), DELIVERED_RULE],
  },
  weekly: {
    period: 'week', metric: 'orders', levels: [cash(10, 150)],
    nameAr: 'أسبوع الـ 10 طلبات', nameEn: 'Ten-order week', descAr: '10 طلبات بكودك من السبت للجمعة.', descEn: 'Ten orders with your code from Saturday to Friday.',
    rules: [d('الأسبوع من السبت للجمعة', 'The week runs from Saturday to Friday'), DELIVERED_RULE],
  },
  monthly: {
    period: 'month', metric: 'sales', levels: [cash(10000, 150), cash(20000, 300), cash(40000, 700)],
    nameAr: 'مبيعات الشهر', nameEn: 'Sales of the month', descAr: '3 درجات، وكل درجة ليها جايزتها فوق عمولتك.', descEn: 'Three steps, each with its own prize on top of your commission.',
    rules: [d('كل درجة بتوصلها بتاخد جايزتها، مش آخر درجة بس', 'Every step you reach pays, not only the last one'), DELIVERED_RULE],
  },
  content: {
    period: 'month', metric: 'content', levels: [{ target: 4, rewardType: 'points', value: 300 }],
    nameAr: '4 بوستات من نفسك', nameEn: 'Four posts of your own', descAr: 'نزّل 4 بوستات أو ريلز عن أوكسيلا من غير حملة، والفريق يقبلهم.', descEn: 'Share four posts or reels about Oxxila outside campaigns, and get them approved.',
    rules: [d('بوستات الحملات مش بتتحسب هنا', 'Campaign posts do not count here'), d('لازم البوست يتقبل من الفريق', 'The team has to approve the post')],
  },
};

export const CUSTOMERS = ['سارة محمود', 'نورهان عادل', 'أمنية حسن', 'ياسمين كمال', 'رنا طارق', 'هبة سعيد', 'مريم أشرف', 'دينا فتحي', 'آية جمال', 'منى إبراهيم', 'شيماء علي', 'إسراء خالد', 'ندى وليد', 'فاطمة رضا', 'سلمى هاني', 'حبيبة عمرو', 'روان شريف', 'مي مصطفى', 'لمياء نبيل', 'جنى أيمن', 'أحمد سمير', 'كريم ماجد', 'مها فوزي', 'بسنت عماد', 'ريهام صلاح', 'علياء ممدوح', 'تقى حسام', 'نهال رأفت', 'محمد زكي', 'هدير صبحي', 'أسماء لطفي', 'غادة منير', 'ملك باسم', 'دعاء شوقي', 'رحمة نادر', 'عمر جلال', 'شهد وائل', 'نادين فؤاد', 'خلود عصام', 'سمر مدحت'];

export const MESSAGES = [
  { daysAgo: 1, read: false, title: 'أسبوع قوي يا {الاسم}', body: 'مبيعاتك الشهر ده أعلى من اللي فات، وفاضلك خطوة على المستوى الماسي.\nلو محتاج صور أو نصوص جاهزة، هتلاقيهم في مركز المعرفة.', button: { label: 'افتح مركز المعرفة', to: '/partners/app/knowledge' } },
  { daysAgo: 9, read: true, title: 'نصوص جديدة للواقي الشمسي', body: 'ضفنا كابشنات وأفكار ريلز جاهزة للواقي الشمسي. انسخها وعدّل فيها بطريقتك.', button: { label: 'شوف الواقي', to: '/partners/app/knowledge' } },
  { daysAgo: 24, read: true, title: 'لينك لكل مكان بتشارك فيه', body: 'من زرار «شارك» هتلاقي لينك لوحده لانستجرام وواتساب وتيك توك، عشان تعرف طلباتك جاية منين.', button: null },
];

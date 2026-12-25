// src/data/knowledge/how.js — «how it works»: one guide per part of the programme, and the questions under it.
// {أقل سحب} / {min withdrawal} and the like are filled from the settings when read (services/partners/knowledge/fill.js).
// A step's key is what the «؟» marks on the dashboard open, and names its pictures in howShots.js.
import { l, q } from './build.js';

const step = (key, [titleAr, textAr], [titleEn, textEn]) => ({ key, titleAr, titleEn, textAr, textEn });

export const howGuides = [
  {
    topic: 'start',
    titleAr: 'ابدأ من هنا', titleEn: 'Start here',
    introAr: 'إنت بتنشر كودك، والناس بتشتري بخصم، وانت بتاخد عمولة على كل طلب يوصل. دي أول 5 حاجات تعملهم.',
    introEn: 'You share your code, people buy with a discount, and you earn a commission on every delivered order. These are the first 5 things to do.',
    steps: [
      step('code', ['خد كودك', 'كودك موجود في الرئيسية. دوس «شارك» عشان تبعته بلينك جاهز، أو «انسخ» وحطه في البايو والستوري.'], ['Get your code', 'Your code is on the home page. Press Share to send it with a ready link, or Copy and put it in your bio and stories.']),
      step('method', ['ضيف طريقة السحب', 'من «حسابي» أو «فلوسي»، ضيف محفظة موبايل أو إنستاباي أو حساب بنك. اعملها من دلوقتي عشان ماتستناش وقت السحب.'], ['Add a payout method', 'In My account or My money, add a mobile wallet, InstaPay or a bank account. Do it now so it is ready when you withdraw.']),
      step('learn', ['اعرف المنتجات', 'في مركز المعرفة هتلاقي كل منتج: بيعمل إيه، ولمين، وتقول إيه عنه، وصور ونصوص جاهزة.'], ['Know the products', 'The knowledge center has every product: what it does, who it is for, what to say about it, and ready pictures and texts.']),
      step('first', ['انشر أول مرة', 'ستوري أو بوست بسيط بكلامك انت. قول إن الكود بيدّي خصم، وإن ليك عمولة عليه.'], ['Make your first post', 'A simple story or post in your own words. Say the code gives a discount, and that you earn a commission on it.']),
      step('follow', ['تابع من الرئيسية', 'الرئيسية بتوريك رصيدك، وآخر الطلبات، والحاجات اللي مستنياك. بص عليها كل يوم.'], ['Follow along from home', 'Home shows your balance, the latest orders and what is waiting for you. Check it every day.']),
    ],
    exampleAr: '', exampleEn: '',
    mistakes: [
      l('تنشر الكود مرة واحدة وتستنى. الناس محتاجة تشوفه كذا مرة.', 'Posting the code once and waiting. People need to see it more than once.'),
      l('تنشره في مواقع الكوبونات أو في إعلان ممول باسم أوكسيلا. ده ممنوع.', 'Putting it on coupon sites or in a paid ad under the Oxxila name. That is not allowed.'),
    ],
    keywords: ['البداية', 'ابدأ', 'أول مرة', 'جديد', 'أعمل إيه', 'start', 'beginner', 'first'],
  },
  {
    topic: 'commission',
    titleAr: 'الكود والعمولة', titleEn: 'Your code and commission',
    introAr: 'أي طلب يتعمل بكودك بيتسجل باسمك لوحده، وعمولته بتتحسب على سعر المنتجات بعد الخصم.',
    introEn: 'Any order placed with your code is recorded under your name automatically. Its commission is counted on the products’ price after the discount.',
    steps: [
      step('use', ['العميل بيستخدم الكود', 'بيكتبه في خانة كود الخصم وهو بيخلّص الطلب، أو يدخل من لينكك والكود يتحط لوحده. العميل بياخد خصم، وانت بتاخد عمولة.'], ['A customer uses the code', 'They type it in the discount box at checkout, or open your link and it is added for them. They get a discount and you get a commission.']),
      step('rate', ['نسبتك منين؟', 'نسبتك حسب مستواك، إلا لو ليك اتفاق خاص مع الفريق. ممكن تزيد لفترة لو كسبت زيادة من تحدي، أو على منتجات معينة في حملة.'], ['Where your rate comes from', 'It follows your level, unless you have your own deal with the team. It can go up for a while with a challenge reward, or on some products in a campaign.']),
      step('count', ['بتتحسب على إيه؟', 'على سعر المنتجات بعد الخصم، من غير الشحن. والنسبة اللي بتتحسب هي نسبتك وقت الطلب.'], ['What it is counted on', 'The products’ price after the discount, without shipping. The rate used is the one you had when the order was placed.']),
      step('see', ['شوف كل طلب', 'كل طلب بيظهر في «فلوسي» بعمولته وحالته أول ما يتعمل.'], ['See every order', 'Every order shows in My money with its commission and state as soon as it is placed.']),
    ],
    exampleAr: 'عميل اشترى منتجات بـ 550 ج.م، وخصم الكود 50، والشحن 60.\nالعمولة على 500 بس. لو نسبتك مثلًا 10%، تبقى 50 ج.م.',
    exampleEn: 'A customer buys products for EGP 550, the code takes off 50, and shipping is 60.\nThe commission is on 500 only. If your rate were 10%, you would get EGP 50.',
    mistakes: [
      l('العميل ينسى يكتب الكود. ابعتله اللينك أحسن: الكود بيتحط لوحده، والطلب بيتحسب لك حتى لو اشترى بعدها بكام يوم من غير الكود.', 'The customer forgets the code. Send the link instead: the code is added for them, and the order still counts for you if they buy without it a few days later.'),
      l('تطلب لنفسك بكودك وتستنى عمولة. طلباتك انت مش بتتحسب.', 'Ordering for yourself with your own code and expecting a commission. Your own orders do not count.'),
    ],
    keywords: ['كود', 'عمولة', 'نسبة', 'نسبتي', 'لينك', 'code', 'commission', 'rate', 'link'],
  },
  {
    topic: 'campaigns',
    titleAr: 'نظام الحملات', titleEn: 'How campaigns work',
    introAr: 'الحملة فرصة من الفريق: مطلوب محدد، ومكافأة محددة. بتقدّم على اللي يناسبك، والفريق بيختار ويرد عليك في يوم معروف.',
    introEn: 'A campaign is an offer from the team: a clear task and a clear reward. You apply to what suits you, and the team picks and answers on a set day.',
    steps: [
      step('kinds', ['اعرف نوع الحملة', '• محتوى: تنزّل ريل أو بوست أو ستوري.\n• مبيعات: توصل لرقم في مدة محددة.\n• منتجات مجانية: تقدّم بفكرة وناخد أحسن الأفكار.\n• عمولة أعلى: نسبة زيادة على منتجات معينة، من غير تقديم.'], ['Know the kind', '• Content: post a reel, a post or a story.\n• Sales: reach a number in a set time.\n• Free products: send an idea and the best ones are picked.\n• Higher commission: extra on some products, no applying.']),
      step('reward', ['اقرأ المطلوب والمكافأة', 'افتح الحملة وشوف: مطلوب إيه، وهتاخد إيه، وآخر يوم للتقديم، ويوم الرد. ماتقدّمش قبل ما تقراهم.'], ['Read the task and the reward', 'Open the campaign and check what is needed, what you get, the last day to apply and the answer day. Do not apply before reading them.']),
      step('apply', ['قدّم', 'دوس «قدّم» وأكّد. لو الحملة فيها منتج، راجع عنوانك. ولو بفكرة، اكتب فكرة محددة: هتبدأ بإيه، وهتوري إيه.'], ['Apply', 'Press Apply and confirm. If there is a product, check your address. If it asks for an idea, write a clear one: how it starts and what it shows.']),
      step('answer', ['استنى الرد', 'التقديم مش معناه إنك اتقبلت. الرد بيوصلك هنا وعلى الإيميل في اليوم المكتوب: اتقبلت، أو اتنقلت للدفعة الجاية لوحدك، أو لأ المرة دي.'], ['Wait for the answer', 'Applying does not mean you are in. The answer comes here and by email on the day written: accepted, moved to the next batch by itself, or not this time.']),
      step('after', ['اتقبلت؟ ابدأ', '• محتوى: المطلوب وميعاده بيظهروا في «التسليمات».\n• مبيعات: المدة بتبدأ من يوم القبول، وبيتحسب كل طلب بكودك وصل للعميل.\nأول ما تخلّص، المكافأة بتنزل في رصيدك.'], ['Accepted? Start', '• Content: the task and its deadline show in Deliveries.\n• Sales: the time starts on the day you are accepted, and every order with your code that is delivered counts.\nWhen you finish, the reward is added to your balance.']),
    ],
    exampleAr: 'حملة مبيعات: 10 طلبات في 14 يوم.\nاتقبلت يوم 1، فأي طلب يتعمل بكودك من يوم 1 لحد يوم 14 ويوصل للعميل بيتحسب. وصل العاشر؟ المكافأة تنزل في رصيدك.',
    exampleEn: 'A sales campaign: 10 orders in 14 days.\nYou are accepted on the 1st, so any order placed with your code from the 1st to the 14th and delivered counts. The tenth is delivered? The reward is added to your balance.',
    mistakes: [
      l('تكتب فكرة عامة زي «هعمل ريل حلو». الفكرة الواضحة هي اللي بتتختار.', 'Sending a vague idea such as “I will make a nice reel”. Clear ideas get picked.'),
      l('تعتذر بعد ما المنتج يوصلك. قبل الشحن مفيش مشكلة، وبعده بيأثر على التزامك.', 'Backing out after the product arrives. Before it ships is fine; after that it affects your record.'),
    ],
    keywords: ['حملة', 'حملات', 'تقديم', 'أقدّم', 'دعوة', 'مبيعات', 'campaign', 'apply', 'invite'],
  },
  {
    topic: 'products',
    titleAr: 'المنتجات المجانية', titleEn: 'Free products',
    introAr: 'المنتج بيوصلك ببلاش لما تتقبل في حملة فيها منتج، أو لما الفريق يبعتلك هدية. وكله بتتابعه من «منتجاتي».',
    introEn: 'A product comes to you free when you are accepted in a campaign that has one, or when the team sends you a gift. Follow them all in My products.',
    steps: [
      step('get', ['تاخد منتج إزاي؟', 'من الحملات اللي فيها منتج: اختار المنتج واكتب فكرتك. الأولوية لأحسن فكرة، مش لعدد المتابعين.'], ['How to get one', 'From campaigns that include a product: choose it and write your idea. The best ideas come first, not the number of followers.']),
      step('address', ['راجع عنوانك', 'اكتب العنوان بالتفصيل ورقم موبايل شغال. من غير عنوان الشحنة مش بتطلع، والعنوان بيتحفظ للمرات الجاية.'], ['Check your address', 'Write the full address and a working mobile number. Nothing ships without it, and it is saved for next time.']),
      step('track', ['تابع الشحنة', 'في «منتجاتي» هتلاقي كل منتج: بيتجهز، أو في الطريق، أو وصل.'], ['Follow the parcel', 'My products shows each one: being prepared, on its way or arrived.']),
      step('arrived', ['وصل؟ قول لنا', 'دوس «وصلني». من اليوم ده بيبدأ ميعاد تسليم المحتوى. لو وصل مكسور أو غلط، بلّغ من صفحة المهمة والميعاد يقف.'], ['It arrived? Tell us', 'Press “I got it”. Your content deadline starts that day. If it is broken or wrong, report it from the task page and the clock stops.']),
    ],
    exampleAr: '', exampleEn: '',
    mistakes: [
      l('رقم موبايل غلط أو مقفول. المندوب مش هيعرف يوصلك.', 'A wrong or closed mobile number. The courier cannot reach you.'),
      l('تفتكر إن الهدية عليها مهمة. الهدية مش مطلوب عنها حاجة.', 'Thinking a gift comes with a task. Nothing is asked for a gift.'),
    ],
    keywords: ['منتج', 'مجاني', 'ببلاش', 'هدية', 'عنوان', 'شحنة', 'PR', 'free', 'gift', 'address', 'parcel'],
  },
  {
    topic: 'challenges',
    titleAr: 'نظام التحديات', titleEn: 'How challenges work',
    introAr: 'التحدي هدف بوقت محدد: توصله، تاخد مكافأة فوق عمولتك. مفيش تقديم، إنت داخل لوحدك.',
    introEn: 'A challenge is a goal with a time limit: reach it and you get a reward on top of your commission. There is nothing to apply to, you are already in.',
    steps: [
      step('see', ['شوف التحديات الشغالة', 'كل تحدي مكتوب عليه الهدف والمكافأة وفاضل قد إيه. الهدف ممكن يبقى طلبات، أو مبيعات، أو عملاء جداد، أو محتوى.'], ['See what is running', 'Each challenge shows its goal, its reward and the time left. The goal can be orders, sales, new customers or content.']),
      step('period', ['المدة بتبدأ وتخلص إمتى؟', '• اليوم: بيتجدد 12 بالليل.\n• الأسبوع: من السبت للجمعة.\n• الشهر: بيتجدد أول كل شهر.\n• المسابقة: ليها تاريخ بداية ونهاية.\nوكل مرة بتبدأ العد من الصفر.'], ['When it starts and ends', '• Day: renews at midnight.\n• Week: Saturday to Friday.\n• Month: renews on the 1st.\n• Competition: has a start and an end date.\nEach round counts from zero.']),
      step('count', ['إيه اللي بيتحسب؟', 'أي طلب اتعمل بكودك جوه المدة ومااتلغاش. تحدي المحتوى بيحسب اللي نزّلته من نفسك واتقبل، مش المطلوب منك في حملة.'], ['What counts', 'Any order placed with your code inside the period and not cancelled. A content challenge counts posts you made on your own that were approved, not campaign tasks.']),
      step('reward', ['المكافأة بتوصل إمتى؟', 'أول ما توصل للهدف بتظهر «في الانتظار»، وبتتأكد لما الطلبات اللي حققت الهدف توصل للعملاء، حتى لو المدة خلصت.\n• فلوس: بتتضاف لرصيدك.\n• نقط: لرصيد نقطك.\n• زيادة عمولة: بتشتغل على طول لحد آخر المدة.'], ['When the reward arrives', 'It shows as pending when you reach the goal, and is confirmed when the orders that reached it are delivered, even after the period ends.\n• Cash: added to your balance.\n• Points: added to your points.\n• Extra commission: works right away until the period ends.']),
      step('levels', ['تحدي بكذا مرحلة', 'بعض التحديات ليها مراحل، وكل مرحلة بمكافأتها. توصل للأولى وتكمّل، فتاخد مكافأة التانية كمان.'], ['A challenge with stages', 'Some challenges have stages, each with its own reward. Reach the first, keep going, and you get the second one too.']),
      step('rank', ['ترتيبك', 'جوه التحدي بتشوف ترتيبك وسط الشركاء. الأسماء بتظهر مختصرة، ومحدش بيشوف مكاسبك.'], ['Your place', 'Inside a challenge you see your place among partners. Names are shortened and nobody sees your earnings.']),
    ],
    exampleAr: 'تحدي الأسبوع: 10 طلبات والمكافأة 200 ج.م.\nعملت 11 طلب، واحد اتلغى، فباقي 10 ولسه محقق الهدف. أول ما الـ 10 يوصلوا، الـ 200 تنزل في رصيدك.',
    exampleEn: 'Weekly challenge: 10 orders for EGP 200.\nYou made 11 and one was cancelled, so 10 are left and the goal still stands. Once the 10 are delivered, the 200 is added to your balance.',
    mistakes: [
      l('تقف عند الرقم بالظبط. لو طلب اتلغى هتنزل تحت الهدف، فزوّد طلب أو اتنين.', 'Stopping exactly at the number. One cancelled order drops you below the goal, so aim for one or two more.'),
      l('تسيبها لآخر يوم. ابدأ بدري، والطلب بيتحسب بوقت ما اتعمل.', 'Leaving it to the last day. Start early; an order counts by the time it was placed.'),
    ],
    keywords: ['تحدي', 'تحديات', 'مكافأة', 'هدف', 'ترتيب', 'مسابقة', 'نقط', 'challenge', 'reward', 'goal', 'ranking'],
  },
  {
    topic: 'deliveries',
    titleAr: 'تسليم المحتوى', titleEn: 'Delivering your content',
    introAr: 'لما تتقبل في حملة محتوى، المطلوب وميعاده بيظهروا في «التسليمات». بتصوّر بجودة كويسة، وتنزّل، وتبعت لنا اللينك والفيديو نفسه، والفريق يراجع.',
    introEn: 'When you are accepted in a content campaign, the task and its deadline show in Deliveries. You film in good quality, post, and send us the link and the video itself, and the team reviews it.',
    steps: [
      step('deadline', ['الميعاد بيبدأ إمتى؟', 'من يوم ما المنتج يوصلك، مش من يوم القبول. الأيام الباقية مكتوبة على كل مهمة.'], ['When the deadline starts', 'From the day the product reaches you, not the day you were accepted. The days left are on every task.']),
      step('task', ['افتح المهمة', 'جوه المهمة هتلاقي المطلوب بالظبط، والتاج اللي لازم تحطه، والحاجات اللي تعملها واللي تبعد عنها. اقراها قبل التصوير.'], ['Open the task', 'It has exactly what is needed, the tag to add, and what to do and avoid. Read it before filming.']),
      step('quality', ['صوّر بجودة كويسة', '• صوّر بالطول (9:16)، بأعلى جودة في كاميرا موبايلك: 1080p على الأقل.\n• نور كويس، وعدسة نضيفة، ومن غير فلاش.\n• صوت واضح ومن غير دوشة.\n• المنتج واسمه باينين.\n• سيب الفيديو على موبايلك بعد ما تنزّله، لأنك هترفعه لنا.'], ['Film in good quality', '• Film upright (9:16) in the best quality of your camera: 1080p or more.\n• Good light, a clean lens and no flash.\n• Clear sound, no noise.\n• The product and its name are easy to see.\n• Keep the video on your phone after posting: you will upload it to us.']),
      step('send', ['نزّل وابعت اللينك', 'انسخ لينك البوست أو الريل وابعته من «التسليمات»، ومعاه سكرين للبوست وسكرين للأرقام.\n• سكرين البوست لازم دايمًا: افتح البوست لحد ما يبان كله (اسم حسابك والصورة والكلام والتاج) وخد السكرين من موبايلك. ماتبعتوش لنفسك على واتساب الأول، لأنه بيقلل الجودة.\n• سكرين الأرقام مش مطلوب لو أرقام حسابك بتيجي لوحدها.\nالستوري بتختفي بعد 24 ساعة، فابعتها قبلها.\nولو ظهر سؤال «هو ده؟»، يبقى لقينا المحتوى بالتاج. أكّد وخلاص.'], ['Post and send the link', 'Copy the link of the post or reel and send it from Deliveries, with a screenshot of the post and one of the numbers.\n• The screenshot of the post is always needed: open the post until all of it shows (your account name, the picture, the text and the tag) and take it on your phone. Do not send it to yourself on WhatsApp first: that lowers the quality.\n• The screenshot of the numbers is not needed if your account gives its numbers by itself.\nA story disappears after 24 hours, so send it before that.\nIf you see “Is this it?”, we found your content by its tag. Just confirm.']),
      step('video', ['ارفع الفيديو نفسه', 'في نفس الصفحة ارفع الفيديو الأصلي: زي ما طلع من موبايلك أو من برنامج المونتاج. ماتنزّلوش من إنستجرام أو تيك توك، عشان جودته بتقل وبيبقى عليه علامة.\n• لازم في ريل الحملة وفي كل ستوري، واختياري في المحتوى الحر.\n• ريل الحملة لحد 1 جيجا. لو النت قطع، كمّل من «تسليماتي».\n• مش معاك؟ دوس «الملف مش معايا» واختار السبب.'], ['Upload the video itself', 'On the same page upload the original video, as it came from your phone or your editing app. Do not download it from Instagram or TikTok: the quality drops and it gets a mark.\n• Needed for the reel of a campaign and for every story, optional for free content.\n• A campaign reel can be up to 1 GB. If the connection drops, go on from Deliveries.\n• Not with you? Press “I don’t have the file” and pick the reason.']),
      step('review', ['المراجعة', 'الفريق بيراجع ويرد. لو طلب تعديل، المطلوب بيتكتب لك؛ عدّل وسلّم تاني. ولما يتعتمد، المكافأة بتنزل لو الحملة ليها مكافأة.'], ['The review', 'The team reviews and answers. If a change is needed it is written for you; fix it and send again. Once approved, the reward is added if the campaign has one.']),
      step('time', ['محتاج وقت أو حصلت مشكلة؟', 'من صفحة المهمة تقدر تطلب {أيام الزيادة} أيام زيادة، مرة واحدة لكل مهمة. ولو المنتج فيه مشكلة بلّغ، والميعاد بيقف لحد ما نرد.'], ['Need time or have a problem?', 'From the task page you can ask for {extra days} more days, once per task. If something is wrong with the product, report it and the clock stops until we answer.']),
      step('commitment', ['التزامك', 'بيتحسب من آخر 6 مهمات خلصوا: كام واحدة سلّمتها في ميعادها. الالتزام العالي بيقدّمك في الحملات الجاية.'], ['Your record', 'It is counted from your last 6 finished tasks: how many were on time. A good record puts you ahead in the next campaigns.']),
      step('own', ['نزّلت حاجة من نفسك؟', 'ابعتها برضه من «التسليمات» كمحتوى حر. لما تتقبل بتديك أولوية في الحملات الجاية، وبتتحسب في تحديات المحتوى.'], ['Posted something on your own?', 'Send it from Deliveries too, as free content. Once approved it gives you priority in the next campaigns and counts in content challenges.']),
    ],
    exampleAr: 'المنتج وصلك يوم 5 ومعاك 14 يوم، يبقى آخر ميعاد يوم 19.\nطلبت وقت زيادة وسلّمت في الميعاد الجديد؟ التزامك مايتأثرش.',
    exampleEn: 'The product arrives on the 5th and you have 14 days, so the deadline is the 19th.\nYou asked for extra time and delivered by the new date? Your record is not affected.',
    mistakes: [
      l('تنسى التاج. انسخه من صفحة المهمة بدل ما تكتبه.', 'Forgetting the tag. Copy it from the task page instead of typing it.'),
      l('تمسح الفيديو من موبايلك قبل ما ترفعه لنا.', 'Deleting the video from your phone before you upload it to us.'),
      l('الحساب خاص. ساعتها لا إحنا ولا الناس هنشوف المحتوى.', 'A private account. Then neither we nor anyone else can see the content.'),
      l('تمسح البوست بعد ما يتعتمد. سيبه منشور.', 'Deleting the post after it is approved. Keep it up.'),
    ],
    keywords: ['تسليم', 'تسليمات', 'لينك', 'فيديو', 'رفع', 'جودة', 'الملف الأصلي', 'video', 'upload', 'quality', 'ميعاد', 'تأخير', 'مراجعة', 'تعديل', 'ستوري', 'التزام', 'deliver', 'deadline', 'review', 'late'],
  },
  {
    topic: 'money',
    titleAr: 'الفلوس والسحب', titleEn: 'Money and withdrawals',
    introAr: 'العمولة بتمشي في 3 خطوات: في الطريق، وبعدها متاحة، وبعدها تتحوّل لك.',
    introEn: 'A commission goes through 3 stages: on the way, then available, then sent to you.',
    steps: [
      step('onway', ['في الطريق', 'أول ما حد يطلب بكودك، العمولة بتظهر «في الطريق». دي لسه مش بتتسحب، لأن الطلب لسه ماوصلش للعميل.'], ['On the way', 'When someone orders with your code, the commission shows as on the way. It cannot be withdrawn yet because the order has not reached the customer.']),
      step('available', ['متاح للسحب', 'أول ما الطلب يوصل للعميل، عمولته بتبقى متاحة على طول. مكافآت الحملات والتحديات بتنزل هنا كمان.'], ['Available to withdraw', 'As soon as the order is delivered, its commission is available. Campaign and challenge cash rewards come here too.']),
      step('method', ['طريقة السحب', 'محفظة موبايل، أو إنستاباي، أو حساب بنك. راجع الرقم والاسم كويس: لو غلط، التحويل بيرجع ويتأخر.'], ['Payout method', 'A mobile wallet, InstaPay or a bank account. Check the number and name carefully: if they are wrong the transfer comes back and is delayed.']),
      step('withdraw', ['اسحب', 'دوس «اسحب» واكتب المبلغ. أقل سحب {أقل سحب} ج.م، والتحويل خلال {أيام التحويل} أيام، وبيوصلك إشعار برقم العملية. بيبقى فيه طلب سحب واحد مفتوح في المرة.'], ['Withdraw', 'Press Withdraw and enter the amount. The minimum is EGP {min withdrawal}, the transfer takes up to {payout days} days, and you get a notice with its reference. Only one request can be open at a time.']),
      step('cancelled', ['ليه رصيدي نقص؟', 'لو طلب اتلغى أو رجع كله، عمولته بتتلغي. ولو رجع جزء منه، بتاخد عمولة الجزء الباقي.'], ['Why did my balance go down?', 'If an order is cancelled or fully returned, its commission is cancelled. If part of it is returned, you keep the commission on the rest.']),
    ],
    exampleAr: 'عندك 300 متاحة و 400 في الطريق.\nتقدر تسحب من الـ 300 بس، لو وصلت لأقل سحب. الـ 400 هتتضاف لما طلباتها توصل.',
    exampleEn: 'You have 300 available and 400 on the way.\nYou can only withdraw from the 300, once it reaches the minimum. The 400 is added when its orders are delivered.',
    mistakes: [
      l('تحسب «في الطريق» كأنها فلوس في إيدك. استنى لما توصل للعميل.', 'Treating “on the way” as money in hand. Wait until it is delivered.'),
      l('تكتب اسم غير الاسم اللي على الحساب.', 'Writing a name different from the one on the account.'),
    ],
    keywords: ['فلوس', 'سحب', 'رصيد', 'محفظة', 'إنستاباي', 'بنك', 'تحويل', 'money', 'withdraw', 'payout', 'balance'],
  },
  {
    topic: 'levels',
    titleAr: 'المستويات', titleEn: 'How levels work',
    introAr: 'كل ما مبيعاتك في الشهر تزيد، مستواك بيطلع ونسبتك بتزيد. وفي مستويات بيزيد خصم عملائك كمان.',
    introEn: 'The more you sell in a month, the higher your level and your rate. On some levels your customers’ discount goes up too.',
    steps: [
      step('sales', ['بيتحسب إيه؟', 'مبيعات كودك اللي وصلت للعملاء في الشهر، بعد الخصم ومن غير الشحن. الطلبات اللي لسه في الطريق بتتحسب لما توصل.'], ['What counts', 'Sales with your code that were delivered this month, after the discount and without shipping. Orders still on the way count once they are delivered.']),
      step('up', ['بتطلع إمتى؟', 'أول ما توصل لرقم المستوى، على طول، من غير ما تستنى آخر الشهر. النسبة الجديدة على الطلبات الجاية، مش اللي فاتت.'], ['When you move up', 'As soon as you reach the level’s number, without waiting for the end of the month. The new rate is for the next orders, not past ones.']),
      step('keep', ['بتفضل عليه قد إيه؟', 'لحد آخر الشهر اللي بعده على الأقل. وكل شهر توصل فيه للرقم تاني، المدة بتتجدد.'], ['How long you keep it', 'At least until the end of the following month. Each month you reach the number again, it is renewed.']),
      step('down', ['ممكن أنزل؟', 'لو المدة خلصت وماوصلتش للرقم في آخر شهر، بتنزل مستوى واحد بس. وبننبهك قبلها بأسبوع.'], ['Can I drop?', 'If the time is up and you did not reach the number in the last month, you go down one level only. We tell you a week before.']),
    ],
    exampleAr: 'وصلت لرقم مستوى جديد يوم 10 يناير.\nمن يوم 10 نسبتك الجديدة شغالة، وبتفضل على المستوى لحد آخر فبراير. ولو وصلت للرقم تاني في فبراير، بتفضل لحد آخر مارس.',
    exampleEn: 'You reach a new level’s number on 10 January.\nYour new rate works from the 10th, and you keep the level until the end of February. Reach the number again in February and you keep it until the end of March.',
    mistakes: [
      l('تحسب الطلبات اللي لسه ماوصلتش.', 'Counting orders that are not delivered yet.'),
      l('ترتاح أول ما تطلع. شهر واحد هادي مش هينزّلك على طول، بس ماتطوّلش.', 'Relaxing once you move up. One quiet month does not drop you at once, but do not let it go on.'),
    ],
    keywords: ['مستوى', 'مستويات', 'فضي', 'دهبي', 'ماسي', 'أطلع', 'أنزل', 'level', 'tier', 'silver', 'gold', 'diamond'],
  },
];

const about = (topic, entry) => ({ ...entry, topic });

/** Questions shown under the guides, and in «questions» with the rest. */
export const howQuestions = [
  about('campaigns', q('how-cmp-notchosen', 'partnership', ['قدّمت على حملة ومااتقبلتش، ليه؟', 'الأماكن محدودة، والفريق بيختار الأنسب للحملة دي. قدّم على اللي بعدها بفكرة أوضح، ونزّل محتوى من نفسك وابعته، لأنه بيديك أولوية.'], ['I applied and was not chosen. Why?', 'Places are limited and the team picks what suits that campaign. Apply to the next one with a clearer idea, and send content you post on your own: it gives you priority.'], 'اترفضت, رفض, مااتقبلتش, rejected')),
  about('campaigns', q('how-cmp-quit', 'partnership', ['قدّمت وغيّرت رأيي، أعمل إيه؟', 'اعتذر من صفحة طلبك على الحملة قبل ما المنتج يتشحن، ومفيش أي تأثير عليك. مكانك بيروح للي بعدك.'], ['I applied and changed my mind. What now?', 'Withdraw from your application page before the product ships and nothing changes for you. Your place goes to the next partner.'], 'اعتذار, أنسحب, ألغي التقديم, withdraw')),
  about('campaigns', q('how-cmp-invite', 'partnership', ['وصلتني دعوة لحملة، يعني إيه؟', 'يعني الفريق اختارك وحجزلك مكان لحد تاريخ مكتوب في الدعوة. لو وافقت بتدخل على طول من غير ما تستنى اختيار.'], ['I got an invitation. What does it mean?', 'The team picked you and is holding a place until the date in the invitation. Accept and you are in, with no waiting.'], 'دعوة, مدعو, invitation')),
  about('products', q('how-prd-pay', 'partnership', ['هدفع حاجة على المنتج أو الشحن؟', 'لأ. منتجات الحملات والهدايا بتوصلك ببلاش، ومن غير مصاريف شحن.'], ['Do I pay for the product or shipping?', 'No. Campaign products and gifts reach you free, with no shipping cost.'], 'مصاريف, شحن مجاني, free shipping')),
  about('products', q('how-prd-late', 'partnership', ['المنتج اتأخر، ميعادي هيضيع؟', 'لأ. ميعاد المحتوى بيبدأ لما المنتج يوصلك. تابع الشحنة من «منتجاتي»، ولو طوّلت كلّم الفريق.'], ['The product is late. Will I lose my time?', 'No. The content deadline starts when the product reaches you. Follow it in My products, and contact the team if it takes long.'], 'اتأخرت, الشحنة, delay')),
  about('challenges', q('how-chl-pending', 'partnership', ['حققت الهدف والمكافأة لسه «في الانتظار»، ليه؟', 'لأنها بتتأكد لما الطلبات اللي حققت الهدف توصل للعملاء. مش محتاج تعمل حاجة، هتتضاف لوحدها.'], ['I reached the goal but the reward is still pending. Why?', 'It is confirmed once the orders that reached the goal are delivered. There is nothing to do, it is added by itself.'], 'معلقة, ماوصلتش, pending')),
  about('challenges', q('how-chl-cancel', 'partnership', ['طلب اتلغى بعد ما حققت الهدف، هخسر المكافأة؟', 'لو لسه فوق الهدف من غيره، لأ. لو نزلت تحته والمكافأة لسه مااتأكدتش، بتتلغي، وبترجع لو وصلت للهدف تاني في نفس المدة.'], ['An order was cancelled after I reached the goal. Do I lose the reward?', 'Not if you are still at the goal without it. If you fall below and the reward is not confirmed yet, it is cancelled, and comes back if you reach the goal again in the same period.'], 'اتلغى, cancelled')),
  about('challenges', q('how-chl-new', 'partnership', ['مين بيتحسب «عميل جديد»؟', 'حد أول طلب ليه في أوكسيلا كان بكودك. لو اشترى قبل كده، طلبه بيديك عمولة عادي، بس مش بيتحسب عميل جديد.'], ['Who counts as a new customer?', 'Someone whose first ever Oxxila order was with your code. If they bought before, you still earn the commission, but they are not a new customer.'], 'عميل جديد, new customer')),
  about('deliveries', q('how-dlv-late', 'partnership', ['فاتني الميعاد، لسه ينفع أسلّم؟', 'أيوه، سلّم في أقرب وقت، بس بيتحسب متأخر ويأثر على التزامك. وتقدر تطلب وقت زيادة لحد يومين بعد الميعاد، لو ماطلبتش قبل كده.'], ['I missed the deadline. Can I still deliver?', 'Yes, send it as soon as you can, but it counts as late and affects your record. You can ask for extra time up to two days after the deadline if you have not used it.'], 'متأخر, اتأخرت, فات, late')),
  about('deliveries', q('how-dlv-original', 'partnership', ['بعتّ لينك الريل، ليه أرفع الفيديو كمان؟', 'لأن المنصات بتقلل جودة الفيديو، واللينك ممكن يختفي. النسخة الأصلية بتفضل محفوظة عندنا بجودتها. ولو الفيديو اتمسح من عندك، دوس «الملف مش معايا» وانت بتسلّم واختار السبب.'], ['I sent the link of the reel. Why upload the video too?', 'Platforms lower the quality of a video, and a link can disappear. The original stays with us in its full quality. If you deleted it, press “I don’t have the file” while delivering and pick the reason.'], 'فيديو, أرفع, الأصلي, جودة, original, upload')),
  about('deliveries', q('how-dlv-found', 'partnership', ['يعني إيه «هو ده؟»', 'لقينا محتوى عليه تاج أوكسيلا وباين إنه بتاعك. قول لنا هو ده المطلوب ولا حاجة تانية. لو ماردتش خلال {ساعات التأكيد} ساعة وعندك مهمة واحدة مناسبة، بيتسلّم لها لوحده.'], ['What is “Is this it?”', 'We found content with the Oxxila tag that looks like yours. Tell us whether it is the task or something else. If you do not answer within {confirm hours} hours and one open task fits, it is delivered for it automatically.'], 'تأكيد, لقينا, found')),
  about('money', q('how-mny-less', 'partnership', ['رصيدي أقل من الحد، أعمل إيه؟', 'أقل سحب {أقل سحب} ج.م. رصيدك بيفضل زي ما هو ومش بيضيع، ولما توصل للحد اسحبه.'], ['My balance is under the minimum. What now?', 'The minimum is EGP {min withdrawal}. Your balance stays and is never lost; withdraw it once you get there.'], 'الحد الأدنى, أقل سحب, minimum')),
  about('money', q('how-mny-rejected', 'partnership', ['طلب السحب اترفض، فلوسي راحت؟', 'لأ، المبلغ بيرجع لرصيدك على طول. غالبًا المشكلة في بيانات الحساب، فراجعها واطلب تاني.'], ['My withdrawal was rejected. Is my money gone?', 'No, the amount goes straight back to your balance. It is usually the account details, so check them and ask again.'], 'اترفض, رفض السحب, rejected')),
  about('levels', q('how-lvl-challenge', 'partnership', ['مكافآت التحديات بتتحسب في المستوى؟', 'لأ. المستوى بيتحسب من مبيعات كودك اللي وصلت للعملاء بس.'], ['Do challenge rewards count toward my level?', 'No. Your level is counted only from delivered sales with your code.'], 'مستوى, level')),
];

/** Questions written before the guides, now shown under one too: seed key → topic. */
export const questionTopics = {
  'gen-commission': 'commission', 'gen-code-use': 'commission', 'gen-code-where': 'commission', 'gen-disclose': 'commission',
  'gen-when-money': 'money', 'gen-withdraw': 'money', 'gen-levels': 'levels', 'gen-claims': 'deliveries', 'gen-shoot': 'deliveries',
};

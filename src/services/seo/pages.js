// src/services/seo/pages.js: the store's fixed pages and their default search texts. The dashboard
// (Website content → SEO) can replace any of them; an empty field there falls back to these.
export const SEO_PAGES = [
  {
    key: 'home',
    path: '/',
    titleAr: 'أوكسيلا فارما | مستحضرات عناية بالبشرة في مصر',
    titleEn: 'Oxxila Pharma | Skin Care & Cosmetics Egypt',
    descriptionAr:
      'تسوق مستحضرات أوكسيلا للعناية بالبشرة: غسول للبشرة الدهنية والمختلطة، سيروم نياسيناميد، كريم ترطيب، وواقي شمس. توصيل لكل محافظات مصر والدفع عند الاستلام.',
    descriptionEn:
      'Shop Oxxila cosmetics in Egypt: cleanser for oily and combination skin, niacinamide serum, moisturizer and SPF 50+ sunscreen. Delivery across Egypt, cash on delivery.',
    h1Ar: 'أوكسيلا فارما للعناية بالبشرة في مصر',
    h1En: 'Oxxila Pharma: skin care and cosmetics in Egypt',
  },
  {
    key: 'shop',
    path: '/shop',
    titleAr: 'تسوق منتجات العناية بالبشرة | أوكسيلا فارما',
    titleEn: 'Shop Skin Care Products in Egypt | Oxxila Pharma',
    descriptionAr:
      'كل منتجات أوكسيلا في مكان واحد: غسول، سيروم نياسيناميد، كريم ترطيب، كريم للبشرة المعرضة للحبوب، وصن بلوك SPF 50+. أسعار بالجنيه المصري وتوصيل لباب البيت.',
    descriptionEn:
      'All Oxxila products in one place: cleanser, niacinamide serum, moisturizer, acne-prone skin cream and SPF 50+ sunscreen. Prices in EGP with home delivery.',
    h1Ar: 'تسوق منتجات أوكسيلا للعناية بالبشرة',
    h1En: 'Shop Oxxila skin care products',
  },
  {
    key: 'categories',
    path: '/categories',
    titleAr: 'أقسام العناية بالبشرة: غسول وسيروم وواقي شمس | أوكسيلا',
    titleEn: 'Skin Care Categories: Cleanser, Serum, Sunscreen | Oxxila',
    descriptionAr:
      'اختر حسب احتياج بشرتك: غسول الوجه، سيروم، كريم ترطيب، وواقي شمس من أوكسيلا فارما، مع فلترة بالسعر والقسم ونوع البشرة.',
    descriptionEn:
      'Browse by what your skin needs: face cleanser, serum, moisturizer and sunscreen from Oxxila Pharma, with filters for price, category and skin type.',
    h1Ar: 'أقسام العناية بالبشرة',
    h1En: 'Skin care categories',
  },
  {
    key: 'docs',
    path: '/docs',
    titleAr: 'عن أوكسيلا وسياسات الشحن والاسترجاع | أوكسيلا فارما',
    titleEn: 'About Oxxila, Shipping & Returns | Oxxila Pharma',
    descriptionAr: 'تعرف على أوكسيلا فارما، وطريقة الطلب والدفع، ومدة الشحن، وسياسة الاستبدال والاسترجاع.',
    descriptionEn: 'About Oxxila Pharma, how to order and pay, delivery times, and the exchange and return policy.',
    h1Ar: 'عن أوكسيلا فارما وسياسات المتجر',
    h1En: 'About Oxxila Pharma and store policies',
  },
  {
    key: 'legal',
    path: '/legal',
    titleAr: 'سياسة الخصوصية والشروط | أوكسيلا فارما',
    titleEn: 'Privacy Policy & Terms | Oxxila Pharma',
    descriptionAr: 'سياسة الخصوصية وشروط الاستخدام وطريقة حذف بياناتك من متجر أوكسيلا فارما.',
    descriptionEn: 'Privacy policy, terms of use and how to delete your data from the Oxxila Pharma store.',
    h1Ar: 'سياسة الخصوصية والشروط',
    h1En: 'Privacy policy and terms',
  },
  {
    key: 'partners',
    path: '/partners',
    titleAr: 'برنامج شركاء أوكسيلا | اكسب عمولة من كل طلب',
    titleEn: 'Oxxila Partners Programme | Earn on Every Order',
    descriptionAr: 'انضم لبرنامج شركاء أوكسيلا فارما، وشارك كود الخصم الخاص بيك، واكسب عمولة على الطلبات اللي تيجي من خلاله.',
    descriptionEn: 'Join the Oxxila Pharma partners programme, share your discount code and earn commission on the orders it brings.',
    h1Ar: 'برنامج شركاء أوكسيلا',
    h1En: 'Oxxila partners programme',
  },
];

export const SEO_PAGE_KEYS = SEO_PAGES.map((page) => page.key);
export const SEO_TEXT_FIELDS = ['titleAr', 'titleEn', 'descriptionAr', 'descriptionEn', 'h1Ar', 'h1En'];

/** Old addresses that only show the categories page: same canonical, never indexed on their own. */
const CATEGORY_ALIASES = /^\/(categories|collections)\/[^/]+$/;

export const findPage = (path) => {
  if (path === '/home') return SEO_PAGES[0];
  if (CATEGORY_ALIASES.test(path)) return SEO_PAGES.find((page) => page.key === 'categories');
  return SEO_PAGES.find((page) => page.path === path) ?? null;
};

// src/services/seo/meta.js: turns a page or a product into its search texts and JSON-LD. Pure: no
// database, so the server HTML, the API and the tests all read the same result.
import { resolveProductPrice, isProductOfferLive } from '../../utils/productOffer.js';
import { RETURN_WINDOW_DAYS } from '../../utils/returnWindow.js';
import { alternates, pageUrl, productPath, siteUrl } from './site.js';
import { SEO_PAGES } from './pages.js';

const DESCRIPTION_MAX = 160;

/** Markdown marks and line breaks from the dashboard text → one plain line. */
export const plainText = (value) =>
  String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\*\*|__|^#+\s*/gm, '')
    .replace(/^\s*[-•]\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

export const shorten = (value, max = DESCRIPTION_MAX) => {
  const text = plainText(value);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > max * 0.6 ? space : cut.length).replace(/[\s،,.:؛;-]+$/, '')}…`;
};

const pick = (source, field, lang) => String(source?.[`${field}${lang === 'en' ? 'En' : 'Ar'}`] ?? '').trim();

const nameOf = (doc, lang) => {
  const en = doc?.nameEn || doc?.name || '';
  return ((lang === 'en' ? en : doc?.nameAr || en) || '').trim().replace(/\s*\.$/, '');
};

const logoUrl = () => `${siteUrl()}/email/oxxila-logo.png`;

/** Cloudinary originals are heavy; crawlers and share previews get a sized JPEG. */
export const shareImage = (url) =>
  typeof url === 'string' && /res\.cloudinary\.com\/.+\/image\/upload\//.test(url)
    ? url.replace('/image/upload/', '/image/upload/c_pad,b_white,w_1200,h_1200,f_jpg,q_auto/')
    : url || logoUrl();

export const organizationLd = (settings) => {
  const social = settings?.social ?? {};
  const hidden = social.hiddenNetworks ?? [];
  const sameAs = ['facebook', 'instagram', 'tiktok', 'youtube', 'twitter', 'linkedin']
    // A bare "https://linkedin.com" is the placeholder of a network nobody filled in.
    .filter((key) => !hidden.includes(key) && /^https?:\/\/[^/]+\/.+/.test(social[key] ?? ''))
    .map((key) => social[key]);
  return {
    '@type': 'Organization',
    '@id': `${siteUrl()}/#organization`,
    name: 'Oxxila Pharma',
    alternateName: 'أوكسيلا فارما',
    url: `${siteUrl()}/`,
    logo: logoUrl(),
    ...(settings?.contact?.email ? { email: settings.contact.email } : {}),
    ...(settings?.contact?.phone ? { telephone: settings.contact.phone } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  };
};

export const breadcrumbLd = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map((item, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: item.name,
    item: item.url,
  })),
});

/** Questions as shown on the page in this language. English needs its own text: never Arabic on /en. */
export const visibleFaqs = (faqs, lang) =>
  (faqs ?? [])
    .map((faq) =>
      lang === 'en'
        ? { question: plainText(faq.questionEn), answer: plainText(faq.answerEn) }
        : { question: plainText(faq.question), answer: plainText(faq.answer) }
    )
    .filter((faq) => faq.question && faq.answer);

export const faqLd = (faqs, lang) => {
  const list = visibleFaqs(faqs, lang);
  if (!list.length) return null;
  return {
    '@type': 'FAQPage',
    inLanguage: lang,
    mainEntity: list.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: { '@type': 'Answer', text: faq.answer },
    })),
  };
};

/** Reviews as the page shows them: public name, stars, title and text, nothing else about the person. */
export const visibleReviews = (reviews) =>
  (reviews ?? [])
    .map((review) => ({
      name: String(review.user?.name ?? '').trim(),
      rating: review.rating,
      title: String(review.title ?? '').trim(),
      comment: String(review.comment ?? '').trim(),
      date: new Date(review.createdAt).toISOString(),
    }))
    // Google needs an author: the review of a deleted account still counts, but is not quoted.
    .filter((review) => review.name && review.comment);

/** Only real reviews: a made-up or empty rating is a policy breach, so without reviews there are no fields. */
export const ratingLd = (rating, reviews) => {
  if (!(rating?.ratingsQuantity > 0 && rating.ratingsAverage > 0)) return {};
  const scale = { bestRating: 5, worstRating: 1 };
  const list = visibleReviews(reviews);
  return {
    aggregateRating: {
      '@type': 'AggregateRating',
      ratingValue: rating.ratingsAverage,
      reviewCount: rating.ratingsQuantity,
      ...scale,
    },
    ...(list.length
      ? {
          review: list.map((review) => ({
            '@type': 'Review',
            author: { '@type': 'Person', name: review.name },
            datePublished: review.date,
            ...(review.title ? { name: review.title } : {}),
            reviewBody: review.comment,
            reviewRating: { '@type': 'Rating', ratingValue: review.rating, ...scale },
          })),
        }
      : {}),
  };
};

export const productTexts = (product, lang) => {
  const name = nameOf(product, lang);
  const description = lang === 'en' ? product.description : product.descriptionAr || product.description;
  const brand = lang === 'en' ? 'Oxxila Pharma' : 'أوكسيلا فارما';
  return {
    title: pick(product.seo, 'title', lang) || `${name} | ${brand}`,
    description: pick(product.seo, 'description', lang) || shorten(description || name),
    h1: pick(product.seo, 'h1', lang) || name,
    name,
    body: plainText(description),
  };
};

/** The returns rule every order follows. The store pays to send it back, as the policy page says (docsContent.ts). */
const returnPolicyLd = (lang) => ({
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'EG',
  returnPolicyCountry: 'EG',
  returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: RETURN_WINDOW_DAYS,
  returnMethod: 'https://schema.org/ReturnByMail',
  returnFees: 'https://schema.org/FreeReturn',
  // The section itself: /refund-policy only forwards to it, and search engines are kept off that address.
  merchantReturnLink: `${pageUrl('/docs', lang)}#refund-policy`,
});

const daysLd = (minValue, maxValue) => ({ '@type': 'QuantitativeValue', minValue, maxValue, unitCode: 'DAY' });

// Google's own number for our category (567 = Health & Beauty > Personal Care > Cosmetics > Skin Care), by category slug.
const GOOGLE_CATEGORY = { 'skin-care': '567' };

/** Google refuses an Arabic category name, so the English one goes out in both languages. */
const categoryLd = (category) => {
  const code = GOOGLE_CATEGORY[category?.slug];
  const name = nameOf(category, 'en');
  const list = [
    code && { '@type': 'CategoryCode', inCodeSet: 'https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt', codeValue: code },
    /[a-z]/i.test(name) && name,
  ].filter(Boolean);
  return list.length ? { category: list } : {};
};

/** `maxShipping`: the dearest delivery in Egypt now; the price itself depends on the address. */
export const productLd = (product, lang, settings, { rating, reviews, maxShipping } = {}) => {
  const texts = productTexts(product, lang);
  const url = pageUrl(productPath(product.slug), lang);
  const delivery = settings?.delivery ?? {};
  return {
    '@type': 'Product',
    '@id': `${url}#product`,
    name: texts.name,
    description: shorten(texts.body || texts.description, 5000),
    image: (product.images ?? []).filter(Boolean).map(shareImage),
    sku: String(product.catalogId || product._id),
    brand: { '@type': 'Brand', name: product.brand?.nameEn || product.brand?.name || 'Oxxila Pharma' },
    ...categoryLd(product.category),
    ...ratingLd(rating, reviews),
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'EGP',
      price: Number(resolveProductPrice(product)).toFixed(2),
      ...(isProductOfferLive(product)
        ? { priceValidUntil: new Date(product.offerEndsAt).toISOString().slice(0, 10) }
        : {}),
      availability: `https://schema.org/${product.stock > 0 ? 'InStock' : 'OutOfStock'}`,
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': `${siteUrl()}/#organization` },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'EG' },
        ...(maxShipping != null ? { shippingRate: { '@type': 'MonetaryAmount', maxValue: maxShipping, currency: 'EGP' } } : {}),
        deliveryTime: {
          '@type': 'ShippingDeliveryTime',
          // As the shipping policy says: ready in 1 to 2 days, then with the courier.
          handlingTime: daysLd(1, 2),
          transitTime: daysLd(delivery.minDays ?? 2, delivery.maxDays ?? 5),
        },
      },
      hasMerchantReturnPolicy: returnPolicyLd(lang),
    },
  };
};

const graph = (...nodes) => ({ '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) });

const homeCrumb = (lang) => ({ name: lang === 'en' ? 'Home' : 'الرئيسية', url: pageUrl('/', lang) });

export const buildProductPage = ({ product, faqs, rating, reviews, maxShipping, settings, lang }) => {
  const texts = productTexts(product, lang);
  const path = productPath(product.slug);
  const faq = visibleFaqs(faqs, lang);
  return {
    ...texts,
    lang,
    canonical: pageUrl(path, lang),
    alternates: alternates(path),
    ogType: 'product',
    image: shareImage(product.images?.[0]),
    price: Number(resolveProductPrice(product)).toFixed(2),
    inStock: product.stock > 0,
    faq,
    rating: rating?.ratingsQuantity > 0 ? rating : null,
    reviews: visibleReviews(reviews),
    links: siteLinks(settings, lang),
    jsonLd: graph(
      organizationLd(settings),
      productLd(product, lang, settings, { rating, reviews, maxShipping }),
      breadcrumbLd([
        homeCrumb(lang),
        { name: lang === 'en' ? 'Shop' : 'المتجر', url: pageUrl('/shop', lang) },
        { name: texts.name, url: pageUrl(path, lang) },
      ]),
      faqLd(faqs, lang)
    ),
  };
};

/** Saved texts over the defaults, field by field. */
export const mergedPages = (settings) => {
  const saved = new Map((settings?.seo?.pages ?? []).map((row) => [row.key, row]));
  return SEO_PAGES.map((page) => {
    const row = saved.get(page.key);
    const out = { ...page };
    for (const field of ['titleAr', 'titleEn', 'descriptionAr', 'descriptionEn', 'h1Ar', 'h1En']) {
      if (row?.[field]?.trim()) out[field] = row[field].trim();
    }
    return out;
  });
};

/** Links to the store's main pages, as in its menu and footer: how a crawler gets from one page to the rest. */
const siteLinks = (settings, lang, except) =>
  mergedPages(settings)
    .filter((page) => page.key !== except)
    .map((page) => ({ name: pick(page, 'h1', lang), url: pageUrl(page.path, lang) }));

export const buildFixedPage = ({ key, settings, products = [], lang }) => {
  const page = mergedPages(settings).find((row) => row.key === key);
  const title = pick(page, 'title', lang);
  return {
    title,
    description: pick(page, 'description', lang),
    h1: pick(page, 'h1', lang),
    body: '',
    lang,
    canonical: pageUrl(page.path, lang),
    alternates: alternates(page.path),
    ogType: 'website',
    image: shareImage(settings?.seo?.shareImage || products[0]?.images?.[0]),
    links: [
      ...products.map((product) => ({ name: nameOf(product, lang), url: pageUrl(productPath(product.slug), lang) })),
      ...siteLinks(settings, lang, key),
    ],
    jsonLd: graph(
      organizationLd(settings),
      key === 'home'
        ? {
            '@type': 'WebSite',
            '@id': `${siteUrl()}/#website`,
            url: `${siteUrl()}/`,
            name: 'Oxxila Pharma',
            inLanguage: ['ar', 'en'],
            publisher: { '@id': `${siteUrl()}/#organization` },
          }
        : breadcrumbLd([homeCrumb(lang), { name: pick(page, 'h1', lang), url: pageUrl(page.path, lang) }]),
      products.length
        ? {
            '@type': 'ItemList',
            itemListElement: products.map((product, index) => ({
              '@type': 'ListItem',
              position: index + 1,
              name: nameOf(product, lang),
              url: pageUrl(productPath(product.slug), lang),
            })),
          }
        : null
    ),
  };
};

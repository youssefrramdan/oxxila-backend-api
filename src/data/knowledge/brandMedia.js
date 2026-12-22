// Pictures about the brand itself, for the media library. Drawn from the site's own logo.
const AT = 'https://res.cloudinary.com/an8gccrh/image/upload';
const keywords = ['لوجو', 'شعار', 'logo', 'brand'];

export default [
  { key: 'logo-white', titleAr: 'لوجو أوكسيلا على أبيض', titleEn: 'Oxxila logo on white', url: `${AT}/v1797921432/oxxila/knowledge/brand/oxxila-logo-on-white.png`, keywords },
  { key: 'logo-purple', titleAr: 'لوجو أوكسيلا على بنفسجي', titleEn: 'Oxxila logo on purple', url: `${AT}/v1797921433/oxxila/knowledge/brand/oxxila-logo-on-purple.png`, keywords },
  { key: 'logo-transparent', titleAr: 'لوجو أوكسيلا من غير خلفية', titleEn: 'Oxxila logo, no background', url: `${AT}/v1797921434/oxxila/knowledge/brand/oxxila-logo-transparent.png`, keywords: [...keywords, 'شفاف', 'transparent'] },
];

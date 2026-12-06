export const FORMATS = {
  '1x1': { width:1080, height:1080, label:'1:1', safeZone:{ top:.055,bottom:.055,left:.055,right:.055 }, source:'Technical crop margin from web-design e68dc36', checkedAt:'2026-12-06' },
  '4x5': { width:1080, height:1350, label:'4:5', safeZone:{ top:.044,bottom:.044,left:.055,right:.055 }, source:'Technical crop margin from web-design e68dc36', checkedAt:'2026-12-06' },
  '9x16': { width:1080, height:1920, label:'9:16', safeZone:{ top:.14,bottom:.35,left:.06,right:.06 }, source:'https://www.facebook.com/business/ads-guide/update/image/instagram-reels', checkedAt:'2026-12-02' },
};
export function safeInsets(format, overrides = {}) {
  const preset = FORMATS[format];
  if (!preset) throw Error('formats: unknown format');
  const result = {};
  for (const side of ['top','bottom','left','right']) {
    const share = overrides[side] ?? preset.safeZone[side];
    if (!Number.isFinite(share) || share < preset.safeZone[side] || share >= .5) throw Error(`safeZones: invalid ${side} in ${format}`);
    result[side] = Math.ceil(share * (['top','bottom'].includes(side) ? preset.height : preset.width));
  }
  return result;
}

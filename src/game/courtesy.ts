export interface CourtesySlogan {
  zh: string;
  en: string;
}

/**
 * Short station courtesy lines shown after every clear.
 * Voice is 香城鐵路: Hong Kong colloquial, phone-length.
 * Index is stable per level: (levelId - 1) % length.
 */
export const COURTESY_SLOGANS: readonly CourtesySlogan[] = [
  { zh: '請先落後上，唔好學黎生衝入去', en: 'Let passengers alight first — don’t rush in like Mr. Lai' },
  { zh: '請行入車廂中間，唔好做「門神」', en: 'Please move inside the car — don’t guard the doors' },
  { zh: '唔該讓吓位，大家趕住返工', en: 'Please give way — everyone has somewhere to be' },
  { zh: '小心月台空隙', en: 'Mind the gap' },
  { zh: '背囊請放低，唔好頂住後面', en: 'Please lower your backpack in crowded cars' },
  { zh: '請讓座畀有需要嘅乘客', en: 'Please offer your seat to those in need' },
  { zh: '講電話請細聲啲，唔好做大聲公', en: 'Please lower your voice on the phone' },
  { zh: '請企喺黃線後，等車門開晒先上', en: 'Stand behind the yellow line until doors fully open' },
  { zh: '急住返工都要排隊，下班車好快到', en: 'Even in a rush for work, queue nicely — next train soon' },
  { zh: '請睇住同行嘅細路', en: 'Please look after children with you' },
];

/** Stable pick by level id (1-based). Falls back to 0 if no id. */
export function pickCourtesy(levelId: number | undefined | null): CourtesySlogan {
  const n = COURTESY_SLOGANS.length;
  const i = Math.max(0, (levelId ?? 1) - 1) % n;
  return COURTESY_SLOGANS[i]!;
}

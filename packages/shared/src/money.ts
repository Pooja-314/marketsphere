/** All money is integer minor units (cents/paise). Never floats. */
export const formatMoney = (minor: number, currency = 'USD', locale = 'en-US') =>
  new Intl.NumberFormat(locale, { style: 'currency', currency }).format(minor / 100);

/** Basis points: 1000 bps = 10%. Rounds half-up to the nearest minor unit. */
export const applyBps = (amountMinor: number, bps: number) => Math.round((amountMinor * bps) / 10_000);

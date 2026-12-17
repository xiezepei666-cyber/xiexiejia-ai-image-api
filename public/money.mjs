export const MAX_MONEY_CENTS=99999999999;
export const LOW_BALANCE_CENTS=1000;

export function parseCents(value,{allowNegative=false}={}) {
  const text=String(value).trim();
  const pattern=allowNegative?/^-?\d+(?:\.\d{1,2})?$/:/^\d+(?:\.\d{1,2})?$/;
  if(!pattern.test(text))throw new Error('金额须为最多两位小数的数字');
  const negative=text.startsWith('-'),[whole,fraction='']=text.replace(/^-/,'').split('.');
  const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(cents)||cents>MAX_MONEY_CENTS)throw new Error('金额超出允许范围');
  return negative&&cents?-cents:cents;
}

export function formatCents(value) {
  if(!Number.isSafeInteger(value))throw new Error('金额格式无效');
  const absolute=Math.abs(value);
  return `${value<0?'-':''}${Math.floor(absolute/100)}.${String(absolute%100).padStart(2,'0')}`;
}

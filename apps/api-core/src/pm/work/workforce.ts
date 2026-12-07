/**
 * People checks. A South African ID number is 13 digits: YYMMDD, then
 * sequence, citizenship and a Luhn check digit. Other identity documents
 * (passports) are accepted as given when they are not 13 digits.
 */
export function saIdProblem(raw: string): string | null {
  const id = raw.replace(/\s/g, '');
  if (!/^\d{13}$/.test(id)) return /^[A-Za-z0-9-]{5,30}$/.test(id) ? null : 'That ID or passport number does not look right';
  const mm = Number(id.slice(2, 4));
  const dd = Number(id.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return 'The ID number does not start with a valid date of birth';
  if (!['0', '1', '2'].includes(id[10]!)) return 'The ID number’s citizenship digit is not valid';
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    let d = Number(id[12 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0 ? null : 'The ID number’s check digit is wrong';
}

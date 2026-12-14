/**
 * Built-in message templates for every code in `ErrorCode`.
 *
 * Placeholders: `{attribute}` (the field's label, or a generic "This field"),
 * and the params of the code (`{min}`, `{max}`, `{options}`, `{multipleOf}`, `{decimals}`, `{count}`).
 * Templates only use params their code always carries, so they never come out half-filled.
 * `'<CODE>.exclusive'` is the variant for an exclusive bound (`params.inclusive === false`).
 * `'<CODE>.<plural category>'` (`'TOO_LONG.one'`) is the variant for a count whose plural category
 * (`Intl.PluralRules`) is that one: "at most 1 character", not "1 characters".
 */

/** Suffix of the template key used for an exclusive bound: `'TOO_SMALL.exclusive'`. */
export const EXCLUSIVE = '.exclusive';

/**
 * The param that counts something in the built-in codes whose text has a noun after the count.
 * Its plural category picks the `'<CODE>.<category>'` variant (`'TOO_FEW.one'`).
 */
export const PLURAL_PARAMS: Readonly<Record<string, string>> = {
  TOO_SHORT: 'min',
  TOO_LONG: 'max',
  TOO_FEW: 'min',
  TOO_MANY: 'max',
  TOO_MANY_DECIMALS: 'decimals',
  TOO_DEEP: 'max',
};

/** English templates. */
export const en: Readonly<Record<string, string>> = {
  VALIDATION_FAILED: 'Some fields are not valid.',
  REQUIRED: '{attribute} is required.',
  INVALID_TYPE: '{attribute} has the wrong type.',
  TOO_SHORT: '{attribute} must be at least {min} characters.',
  TOO_LONG: '{attribute} must be at most {max} characters.',
  TOO_FEW: '{attribute} must have at least {min} items.',
  TOO_MANY: '{attribute} must have at most {max} items.',
  TOO_SMALL: '{attribute} must be at least {min}.',
  TOO_BIG: '{attribute} must be at most {max}.',
  'TOO_SMALL.exclusive': '{attribute} must be greater than {min}.',
  'TOO_BIG.exclusive': '{attribute} must be less than {max}.',
  INVALID_FORMAT: '{attribute} is not in the correct format.',
  INVALID_EMAIL: '{attribute} must be a valid email address.',
  INVALID_URL: '{attribute} must be a valid URL.',
  INVALID_DATE: '{attribute} must be a valid date.',
  INVALID_OPTION: '{attribute} must be {options}.',
  NOT_MULTIPLE_OF: '{attribute} must be a multiple of {multipleOf}.',
  NOT_UNIQUE: 'This value is a duplicate.',
  TOO_EARLY: '{attribute} must be on or after {min}.',
  TOO_LATE: '{attribute} must be on or before {max}.',
  TOO_MANY_DECIMALS: '{attribute} can have at most {decimals} decimal places.',
  INVALID_TIMEZONE: '{attribute} must be a valid time zone.',
  INVALID_LOCALE: '{attribute} must be a valid locale.',
  UNKNOWN_FIELD: '{attribute} is not allowed.',
  TOO_MANY_UNKNOWN_FIELDS: 'Too many fields that are not allowed ({count}); only the first {max} are listed.',
  TOO_MANY_ISSUES: 'Too many errors ({count}); only the first {max} are listed.',
  TOO_DEEP: '{attribute} is nested too deeply (at most {max} levels).',
  INVALID: '{attribute} is invalid.',
  // Singular variants (plural category `one`). Bangla counts take no plural, so `bn` has none.
  'TOO_SHORT.one': '{attribute} must be at least {min} character.',
  'TOO_LONG.one': '{attribute} must be at most {max} character.',
  'TOO_FEW.one': '{attribute} must have at least {min} item.',
  'TOO_MANY.one': '{attribute} must have at most {max} item.',
  'TOO_MANY_DECIMALS.one': '{attribute} can have at most {decimals} decimal place.',
  'TOO_DEEP.one': '{attribute} is nested too deeply (at most {max} level).',
};

/** Bangla templates. */
export const bn: Readonly<Record<string, string>> = {
  VALIDATION_FAILED: 'কিছু তথ্য সঠিক নয়।',
  REQUIRED: '{attribute} দিতে হবে।',
  INVALID_TYPE: '{attribute} সঠিক ধরনের নয়।',
  TOO_SHORT: '{attribute} কমপক্ষে {min} অক্ষরের হতে হবে।',
  TOO_LONG: '{attribute} সর্বোচ্চ {max} অক্ষরের হতে পারে।',
  TOO_FEW: '{attribute} কমপক্ষে {min}টি দিতে হবে।',
  TOO_MANY: '{attribute} সর্বোচ্চ {max}টি দেওয়া যাবে।',
  TOO_SMALL: '{attribute} কমপক্ষে {min} হতে হবে।',
  TOO_BIG: '{attribute} সর্বোচ্চ {max} হতে পারে।',
  'TOO_SMALL.exclusive': '{attribute} {min}-এর বেশি হতে হবে।',
  'TOO_BIG.exclusive': '{attribute} {max}-এর কম হতে হবে।',
  INVALID_FORMAT: '{attribute} সঠিক ফরম্যাটে নেই।',
  INVALID_EMAIL: '{attribute} একটি সঠিক ইমেইল ঠিকানা হতে হবে।',
  INVALID_URL: '{attribute} একটি সঠিক লিংক (URL) হতে হবে।',
  INVALID_DATE: '{attribute} একটি সঠিক তারিখ হতে হবে।',
  INVALID_OPTION: '{attribute} {options} হতে হবে।',
  NOT_MULTIPLE_OF: '{attribute} {multipleOf}-এর গুণিতক হতে হবে।',
  NOT_UNIQUE: 'এই মান একাধিকবার দেওয়া হয়েছে।',
  TOO_EARLY: '{attribute} {min} বা তার পরের হতে হবে।',
  TOO_LATE: '{attribute} {max} বা তার আগের হতে হবে।',
  TOO_MANY_DECIMALS: '{attribute} দশমিকের পর সর্বোচ্চ {decimals}টি অঙ্কের হতে পারে।',
  INVALID_TIMEZONE: '{attribute} একটি সঠিক টাইম জোন হতে হবে।',
  INVALID_LOCALE: '{attribute} একটি সঠিক ভাষা-কোড হতে হবে।',
  UNKNOWN_FIELD: '{attribute} এখানে দেওয়া যাবে না।',
  TOO_MANY_UNKNOWN_FIELDS: 'অনুমোদিত নয় এমন তথ্য অনেক বেশি ({count}টি); শুধু প্রথম {max}টি দেখানো হলো।',
  TOO_MANY_ISSUES: 'ভুল অনেক বেশি ({count}টি); শুধু প্রথম {max}টি দেখানো হলো।',
  TOO_DEEP: '{attribute} সর্বোচ্চ {max} স্তর পর্যন্ত ভেতরে থাকতে পারে।',
  INVALID: '{attribute} সঠিক নয়।',
};

/**
 * The generic `{attribute}` when no label is known for a field. Another locale gets one through
 * `MessagesOptions.attributes` (`{ fr: { '*': 'Ce champ' } }`).
 */
export const genericAttribute: Readonly<Record<string, string>> = {
  en: 'This field',
  bn: 'এই তথ্য',
};

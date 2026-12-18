/**
 * Lightweight formula helpers (`formatNumber` and `unsupportedFunctions`) kept separate from the
 * full Univer plugin graph in `./index.ts`, so the server API process and preview worker can
 * format numbers and check unsupported function names without loading `@univerjs/docs`,
 * `@univerjs/sheets`, `@univerjs/sheets-formula`, `@univerjs/engine-formula`, or any facades.
 */
import { DateSystem, numfmt } from '@univerjs/core'

/**
 * Upper-case names of the functions `@univerjs/engine-formula` implements. Verified for exact
 * equality against `ALL_IMPLEMENTED_FUNCTIONS_SET` in `formula/index.test.ts`.
 */
export const IMPLEMENTED_FUNCTIONS: ReadonlySet<string> = new Set([
  'ABS', 'ACCRINT', 'ACCRINTM', 'ACOS', 'ACOSH', 'ACOT', 'ACOTH', 'ADDRESS', 'AGGREGATE', 'AMORDEGRC',
  'AMORLINC', 'ANCHORARRAY', 'AND', 'ARABIC', 'AREAS', 'ARRAYTOTEXT', 'ARRAY_CONSTRAIN', 'ASC', 'ASIN', 'ASINH',
  'ATAN', 'ATAN2', 'ATANH', 'AVEDEV', 'AVERAGE', 'AVERAGE.WEIGHTED', 'AVERAGEA', 'AVERAGEIF', 'AVERAGEIFS', 'BAHTTEXT',
  'BASE', 'BESSELI', 'BESSELJ', 'BESSELK', 'BESSELY', 'BETA.DIST', 'BETA.INV', 'BETADIST', 'BETAINV', 'BIN2DEC',
  'BIN2HEX', 'BIN2OCT', 'BINOM.DIST', 'BINOM.DIST.RANGE', 'BINOM.INV', 'BINOMDIST', 'BITAND', 'BITLSHIFT', 'BITOR', 'BITRSHIFT',
  'BITXOR', 'BYCOL', 'BYROW', 'CEILING', 'CEILING.MATH', 'CEILING.PRECISE', 'CELL', 'CHAR', 'CHIDIST', 'CHIINV',
  'CHISQ.DIST', 'CHISQ.DIST.RT', 'CHISQ.INV', 'CHISQ.INV.RT', 'CHISQ.TEST', 'CHITEST', 'CHOOSE', 'CHOOSECOLS', 'CHOOSEROWS', 'CLEAN',
  'CODE', 'COLUMN', 'COLUMNS', 'COMBIN', 'COMBINA', 'COMPARE', 'COMPLEX', 'CONCAT', 'CONCATENATE', 'CONFIDENCE',
  'CONFIDENCE.NORM', 'CONFIDENCE.T', 'CONVERT', 'CORREL', 'COS', 'COSH', 'COT', 'COTH', 'COUNT', 'COUNTA',
  'COUNTBLANK', 'COUNTIF', 'COUNTIFS', 'COUPDAYBS', 'COUPDAYS', 'COUPDAYSNC', 'COUPNCD', 'COUPNUM', 'COUPPCD', 'COVAR',
  'COVARIANCE.P', 'COVARIANCE.S', 'CRITBINOM', 'CSC', 'CSCH', 'CUBE', 'CUMIPMT', 'CUMPRINC', 'DATE', 'DATEDIF',
  'DATEVALUE', 'DAVERAGE', 'DAY', 'DAYS', 'DAYS360', 'DB', 'DBCS', 'DCOUNT', 'DCOUNTA', 'DDB',
  'DEC2BIN', 'DEC2HEX', 'DEC2OCT', 'DECIMAL', 'DEGREES', 'DELTA', 'DEVSQ', 'DGET', 'DISC', 'DIVIDED',
  'DMAX', 'DMIN', 'DOLLAR', 'DOLLARDE', 'DOLLARFR', 'DPRODUCT', 'DROP', 'DSTDEV', 'DSTDEVP', 'DSUM',
  'DURATION', 'DVAR', 'DVARP', 'EDATE', 'EFFECT', 'ENCODEURL', 'EOMONTH', 'EPOCHTODATE', 'ERF', 'ERF.PRECISE',
  'ERFC', 'ERFC.PRECISE', 'ERROR.TYPE', 'EUROCONVERT', 'EVEN', 'EXACT', 'EXP', 'EXPAND', 'EXPON.DIST', 'EXPONDIST',
  'F.DIST', 'F.DIST.RT', 'F.INV', 'F.INV.RT', 'F.TEST', 'FACT', 'FACTDOUBLE', 'FALSE', 'FDIST', 'FILTER',
  'FILTERXML', 'FIND', 'FINDB', 'FINV', 'FISHER', 'FISHERINV', 'FIXED', 'FLATTEN', 'FLOOR', 'FLOOR.MATH',
  'FLOOR.PRECISE', 'FORECAST', 'FORECAST.LINEAR', 'FORMULATEXT', 'FREQUENCY', 'FTEST', 'FV', 'FVSCHEDULE', 'GAMMA', 'GAMMA.DIST',
  'GAMMA.INV', 'GAMMADIST', 'GAMMAINV', 'GAMMALN', 'GAMMALN.PRECISE', 'GAUSS', 'GCD', 'GEOMEAN', 'GESTEP', 'GETPIVOTDATA',
  'GROUPBY', 'GROWTH', 'HARMEAN', 'HEX2BIN', 'HEX2DEC', 'HEX2OCT', 'HLOOKUP', 'HOUR', 'HSTACK', 'HYPERLINK',
  'HYPGEOM.DIST', 'HYPGEOMDIST', 'IF', 'IFERROR', 'IFNA', 'IFS', 'IMABS', 'IMAGE', 'IMAGINARY', 'IMARGUMENT',
  'IMCONJUGATE', 'IMCOS', 'IMCOSH', 'IMCOT', 'IMCOTH', 'IMCSC', 'IMCSCH', 'IMDIV', 'IMEXP', 'IMLN',
  'IMLOG', 'IMLOG10', 'IMLOG2', 'IMPOWER', 'IMPRODUCT', 'IMREAL', 'IMSEC', 'IMSECH', 'IMSIN', 'IMSINH',
  'IMSQRT', 'IMSUB', 'IMSUM', 'IMTAN', 'IMTANH', 'INDEX', 'INDIRECT', 'INT', 'INTERCEPT', 'INTRATE',
  'IPMT', 'IRR', 'ISBETWEEN', 'ISBLANK', 'ISDATE', 'ISEMAIL', 'ISERR', 'ISERROR', 'ISEVEN', 'ISFORMULA',
  'ISLOGICAL', 'ISNA', 'ISNONTEXT', 'ISNUMBER', 'ISO.CEILING', 'ISODD', 'ISOWEEKNUM', 'ISPMT', 'ISREF', 'ISTEXT',
  'ISURL', 'KURT', 'LAMBDA', 'LARGE', 'LCM', 'LEFT', 'LEFTB', 'LEN', 'LENB', 'LET',
  'LINEST', 'LN', 'LOG', 'LOG10', 'LOGEST', 'LOGINV', 'LOGNORM.DIST', 'LOGNORM.INV', 'LOGNORMDIST', 'LOOKUP',
  'LOWER', 'MAKEARRAY', 'MAP', 'MARGINOFERROR', 'MATCH', 'MAX', 'MAXA', 'MAXIFS', 'MDETERM', 'MDURATION',
  'MEDIAN', 'MID', 'MIDB', 'MIN', 'MINA', 'MINIFS', 'MINUS', 'MINUTE', 'MINVERSE', 'MIRR',
  'MMULT', 'MOD', 'MODE', 'MODE.MULT', 'MODE.SNGL', 'MONTH', 'MROUND', 'MULTINOMIAL', 'MULTIPLY', 'MUNIT',
  'N', 'NA', 'NEGBINOM.DIST', 'NEGBINOMDIST', 'NETWORKDAYS', 'NETWORKDAYS.INTL', 'NOMINAL', 'NORM.DIST', 'NORM.INV', 'NORM.S.DIST',
  'NORM.S.INV', 'NORMDIST', 'NORMINV', 'NORMSDIST', 'NORMSINV', 'NOT', 'NOW', 'NPER', 'NPV', 'NUMBERSTRING',
  'NUMBERVALUE', 'OCT2BIN', 'OCT2DEC', 'OCT2HEX', 'ODD', 'ODDFPRICE', 'ODDFYIELD', 'ODDLPRICE', 'ODDLYIELD', 'OFFSET',
  'OR', 'PDURATION', 'PEARSON', 'PERCENTILE', 'PERCENTILE.EXC', 'PERCENTILE.INC', 'PERCENTOF', 'PERCENTRANK', 'PERCENTRANK.EXC', 'PERCENTRANK.INC',
  'PERMUT', 'PERMUTATIONA', 'PHI', 'PI', 'PLUS', 'PMT', 'POISSON', 'POISSON.DIST', 'POWER', 'PPMT',
  'PRICE', 'PRICEDISC', 'PRICEMAT', 'PROB', 'PRODUCT', 'PROPER', 'PV', 'QUARTILE', 'QUARTILE.EXC', 'QUARTILE.INC',
  'QUOTIENT', 'RADIANS', 'RAND', 'RANDARRAY', 'RANDBETWEEN', 'RANK', 'RANK.AVG', 'RANK.EQ', 'RATE', 'RECEIVED',
  'REDUCE', 'REGEXEXTRACT', 'REGEXMATCH', 'REGEXREPLACE', 'REGEXTEST', 'REPLACE', 'REPLACEB', 'REPT', 'RIGHT', 'RIGHTB',
  'ROMAN', 'ROUND', 'ROUNDBANK', 'ROUNDDOWN', 'ROUNDUP', 'ROW', 'ROWS', 'RRI', 'RSQ', 'SCAN',
  'SEARCH', 'SEARCHB', 'SEC', 'SECH', 'SECOND', 'SEQUENCE', 'SERIESSUM', 'SHEET', 'SHEETS', 'SIGN',
  'SIN', 'SINH', 'SKEW', 'SKEW.P', 'SLN', 'SLOPE', 'SMALL', 'SORT', 'SORTBY', 'SQRT',
  'SQRTPI', 'STANDARDIZE', 'STDEV', 'STDEV.P', 'STDEV.S', 'STDEVA', 'STDEVP', 'STDEVPA', 'STEYX', 'SUBSTITUTE',
  'SUBTOTAL', 'SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT', 'SUMSQ', 'SUMX2MY2', 'SUMX2PY2', 'SUMXMY2', 'SWITCH',
  'SYD', 'T', 'T.DIST', 'T.DIST.2T', 'T.DIST.RT', 'T.INV', 'T.INV.2T', 'T.TEST', 'TAKE', 'TAN',
  'TANH', 'TBILLEQ', 'TBILLPRICE', 'TBILLYIELD', 'TDIST', 'TEXT', 'TEXTAFTER', 'TEXTBEFORE', 'TEXTJOIN', 'TEXTSPLIT',
  'TIME', 'TIMEVALUE', 'TINV', 'TOCOL', 'TODAY', 'TOROW', 'TO_DATE', 'TRANSPOSE', 'TREND', 'TRIM',
  'TRIMMEAN', 'TRUE', 'TRUNC', 'TTEST', 'TYPE', 'UNICHAR', 'UNICODE', 'UNIQUE', 'UPPER', 'VALUE',
  'VALUETOTEXT', 'VAR', 'VAR.P', 'VAR.S', 'VARA', 'VARP', 'VARPA', 'VDB', 'VLOOKUP', 'VSTACK',
  'WEEKDAY', 'WEEKNUM', 'WEIBULL', 'WEIBULL.DIST', 'WORKDAY', 'WORKDAY.INTL', 'WRAPCOLS', 'WRAPROWS', 'XIRR', 'XLOOKUP',
  'XMATCH', 'XNPV', 'XOR', 'YEAR', 'YEARFRAC', 'YIELD', 'YIELDDISC', 'YIELDMAT', 'Z.TEST', 'ZTEST',
])

/**
 * The functions among `names` (upper-case, without `_xlfn.`-style prefixes) that the engine
 * cannot calculate: their cells show `#NAME?` until the formula changes.
 */
export function unsupportedFunctions(names: Iterable<string>): string[] {
  const out = new Set<string>()
  for (const name of names) if (!IMPLEMENTED_FUNCTIONS.has(name.toUpperCase())) out.add(name.toUpperCase())
  return [...out].sort()
}

export interface FormatNumberOptions {
  /** Interpret date serials under the Excel 1904 date system (serial 0 = 1904-01-01). */
  date1904?: boolean
}

/**
 * A number as it reads in an Excel number format (`$#,##0.00` → `$1,250.50`, `yyyy-mm-dd` → a
 * date), with Univer's formatter (the editor's); null for a format it cannot read.
 */
export function formatNumber(value: number, numFmt: string, options?: FormatNumberOptions): string | null {
  try {
    const text = options?.date1904
      ? numfmt.format(numFmt, value, { dateSystem: DateSystem.Date1904 })
      : numfmt.format(numFmt, value)
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

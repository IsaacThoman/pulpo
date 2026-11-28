export interface PlaceQuery {
  query: string
  location?: string
  openNow?: boolean
}

export interface PlaceResult {
  name: string
  address: string
  website?: string
  phone?: string
  category?: string
  summary?: string
  priceLevel?: string
  googlePlaceId?: string
  coordinates?: [number, number]
  todayHours?: string[]
  weeklyHours?: { day: string; hours: string }[]
  openNow?: boolean
  rating?: { value: number; max: number; count?: number }
}

export type PlaceProvider = 'brave' | 'firecrawl'

export const placeProviderNames: Record<PlaceProvider, string> = {
  brave: 'Brave', firecrawl: 'Firecrawl Maps',
}

export interface PlaceResponse {
  provider: PlaceProvider
  results: PlaceResult[]
  correction?: string
  unverifiedHours?: number
}

interface PlaceIntent extends PlaceQuery {
  needsLocation?: { term: string; connector: string }
}

// Require an area or a strong local cue. Category names alone are often informational.
const localTypes = [
  /restaurants?|caf[eé]s?|coffee(?: shops?|houses?)?|baker(?:y|ies)|pizza(?: places?)?|pizzerias?|sushi|ramen|tacos?|burgers?|pho|barbecue|bbq|ice cream|gelato|boba|bubble tea|diners?|pubs?|(?:cocktail |wine |sports )?bars?|brewer(?:y|ies)|winer(?:y|ies)|food trucks?|delis?|steakhouses?|brunch|burritos?|dumplings?|dim sum|falafel/,
  /(?:african|american|brazilian|caribbean|chinese|ethiopian|french|greek|indian|italian|japanese|korean|lebanese|mediterranean|mexican|middle eastern|spanish|thai|turkish|vegan|vegetarian|vietnamese) (?:food|cuisine|takeout)/,
  /dentists?|doctors?|clinics?|urgent care(?: centers?)?|hospitals?|pediatricians?|dermatologists?|optometrists?|chiropractors?|physical therap(?:y|ists?)|physiotherap(?:y|ists?)|veterinarians?|vets?|pharmac(?:y|ies)|drug\s?stores?/,
  /barbers?|barber\s?shops?|(?:hair |nail |beauty )?salons?|spas?|tailors?|dry cleaners?|laundromats?|plumbers?|electricians?|locksmiths?|mechanics?|auto repair(?: shops?)?|car wash(?:es)?|tire shops?|movers?|moving companies|(?:self )?storage units?|coworking(?: spaces?)?|post offices?|ups(?: stores?)?|fedex(?: offices?)?|banks?|atms?|notar(?:y|ies)(?: public)?/,
  /(?:climbing )?gyms?|yoga(?: studios?)?|pilates(?: studios?)?|swimming pools?|parks?|playgrounds?|golf courses?|bowling alleys|bowling alley|(?:movie )?theat(?:er|re)s?|cinemas?|museums?|zoos?|aquariums?|librar(?:y|ies)|book\s?(?:stores?|shops?)/,
  /grocer(?:y stores?|ies)|supermarkets?|farmers['’]? markets?|hardware stores?|pet stores?|flower shops?|florists?|thrift stores?|bike shops?|electronics stores?|shopping (?:malls?|centers?)|department stores?|discount stores?|warehouse clubs?|convenience stores?|target|costco|trader joe['’]s|walmart|aldi|whole foods(?: market)?|starbucks|mcdonald['’]s/,
  /hotels?|motels?|hostels?|camp\s?grounds?|gas stations?|(?:ev|electric vehicle) chargers?|(?:ev |electric vehicle )?charging stations?|parking garages?|airports?|(?:train|railway|subway|metro|bus) stations?/,
]
const localType = new RegExp(`(?:^|\\s)(?:${localTypes.map(pattern => pattern.source).join('|')})$`, 'iu')
const informationalTerm = /^(?:how|what|where|who|why|when)\b|\b(?:(?:history|origins?)\s+of|ingredients|nutrition|calories|recipes?|salary|salaries|definition|meaning\s+of|stock\s+price|wikipedia|youtube|lyrics|movie\s+reviews?|reviews?\s+of|research\s+on|jobs?|careers?|statistics|requirements|training|certification|side\s+effects|(?:credit|working|sleep|daylight|flight)\s+hours)\b/i
const informationalEnding = /\b(?:history|origins?)$/i
const nonGeographicArea = /^(?:(?:a|an|the)\s+(?:pan|pot|bowl|cup|oven|pressure cooker|slow cooker|air fryer|microwave|movie|film|game|morning|evening)\b|(?:minecraft|roblox|pregnancy|general|theory)\b)/i
const openNowPattern = /\s+(?:that (?:are|is) )?(?:open now|currently open)(?=\s|$)/i
const hoursPattern = /\s+(?:(?:opening|closing|store|business)\s+)?hours$/i
const allDayPattern = /^(?:24[- ]hours?|24\/7)\s+/i
const postalPattern = /^(.+?)\s+(\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/i

function isLocalTerm(term: string, hours?: boolean) {
  if (informationalEnding.test(term)) return false
  if (localType.test(term)) return true
  // Hours queries can name a business with no category, e.g. “Little Owl hours”.
  return !!hours && /^[\p{L}\d][\p{L}\d'’&. -]{1,79}$/u.test(term)
    && /(?:['’]|^\p{Lu}|\s\p{Lu})/u.test(term)
    && !/^(?:the|my|our|your|school|office|work|part time|full time|[\d -]+)\b/i.test(term)
}

export function placeIntent(query: string): PlaceIntent | undefined {
  const expression = query.trim().replace(/\?$/, '').trim().replace(/\s+/g, ' ')
  if (expression.length > 500 || /["!]|\b(?:site|filetype):/i.test(expression) || informationalTerm.test(expression)) return

  const text = expression.replace(openNowPattern, '')
  const openNow = text !== expression
  const hours = hoursPattern.test(text)
  const search = text.replace(hoursPattern, '')
  const withArea = /^(.+?)\s+(near|around|in)\s+([\p{L}\p{N}+-].*)$/iu.exec(search)
  if (withArea) {
    const [, term, connector, area] = withArea
    const termHours = hoursPattern.test(term)
    if (!isLocalTerm(term.replace(hoursPattern, ''), hours || termHours) || nonGeographicArea.test(area)) return
    if (/^(?:me|here|my location)$/i.test(area)) {
      return { query: text, openNow, needsLocation: { term: hours ? `${term} hours` : term, connector } }
    }
    return { query: text, openNow, ...(connector.toLowerCase() === 'in' ? { location: area.slice(0, 150) } : {}) }
  }

  const postal = postalPattern.exec(search)
  if (postal && isLocalTerm(postal[1], hours)) return { query: text, location: postal[2], openNow }

  const nearest = /^(?:closest|nearest)\s+(.+?)(?:\s+to me)?$/i.exec(search)
  const nearby = /^(.+?)\s+nearby$/i.exec(search)
  const term = nearest?.[1] ?? nearby?.[1] ?? (openNow || hours || allDayPattern.test(search) ? search : undefined)
  if (!term || !isLocalTerm(term, hours)) return
  return { query: text, openNow, needsLocation: { term: hours ? `${term} hours` : term, connector: 'near' } }
}

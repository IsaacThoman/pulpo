import { describe, expect, it } from 'vitest'
import { placeIntent } from './places'

describe('local places intent', () => {
  it('keeps landmark context and turns an explicit opening-hours request into a filter', () => {
    expect(placeIntent('coffee shops near Grand Central Terminal open now')).toEqual({
      query: 'coffee shops near Grand Central Terminal', openNow: true,
    })
    expect(placeIntent('hotels in Montréal?')).toEqual({ query: 'hotels in Montréal', location: 'Montréal', openNow: false })
    expect(placeIntent('café near Gare de Lyon')).toMatchObject({ query: 'café near Gare de Lyon' })
    expect(placeIntent('public library near Pike Place Market Seattle')).toMatchObject({ query: 'public library near Pike Place Market Seattle' })
  })

  it('asks for a user-supplied area when the search only says near me', () => {
    expect(placeIntent('cafés that are open now around here')).toEqual({
      query: 'cafés around here', openNow: true, needsLocation: { term: 'cafés', connector: 'around' },
    })
  })

  it('looks up dishes and cuisines with the same area and hours handling as venues', () => {
    expect(placeIntent('vegetarian ramen near Union Square SF')).toEqual({
      query: 'vegetarian ramen near Union Square SF', openNow: false,
    })
    expect(placeIntent('best tacos in Queens')).toEqual({
      query: 'best tacos in Queens', location: 'Queens', openNow: false,
    })
    expect(placeIntent('Thai food around here open now')).toEqual({
      query: 'Thai food around here', openNow: true, needsLocation: { term: 'Thai food', connector: 'around' },
    })
    expect(placeIntent('ice cream near Bryant Park')).toMatchObject({ query: 'ice cream near Bryant Park' })
  })

  it('leaves ordinary, exact, operator, and first-result searches with the Web provider', () => {
    for (const query of ['history of coffee', 'restaurants', 'hotels in Paris !', '"coffee shops" in Boston',
      'restaurants near Chicago site:example.com', 'cooking patterns in Rust']) {
      expect(placeIntent(query)).toBeUndefined()
    }
  })

  it.each([
    'how to make ramen in a pressure cooker',
    'recipe for sushi in a bowl',
    'pizza recipes in a cast iron pan',
    'the history of ramen in Japan',
    'history of coffee shops in Seattle',
    'pizza origins in Italy',
  ])('leaves informational searches such as %s with the Web provider', query => {
    expect(placeIntent(query)).toBeUndefined()
  })
})

describe('expanded local intent', () => {
  it.each([
    'bakeries', 'cocktail bars', 'breweries', 'steakhouses', 'Mediterranean food', 'dessert cafés', 'food trucks', 'brunch',
    'dentists', 'urgent care centers', 'pediatricians', 'physical therapy', 'vets', 'drugstores',
    'dry cleaners', 'laundromats', 'locksmiths', 'auto repair shops', 'car washes', 'self storage units', 'UPS Store', 'ATMs', 'notaries public',
    'yoga studios', 'climbing gyms', 'swimming pools', 'golf courses', 'bowling alleys', 'movie theatres', 'natural history museum', 'bookshops',
    'farmers’ markets', 'florists', 'thrift stores', 'electronics stores', 'Trader Joe’s', 'warehouse clubs',
    'campgrounds', 'EV chargers', 'electric vehicle charging stations', 'parking garages', 'metro stations',
  ])('detects %s with a geographic area', term => {
    expect(placeIntent(term + ' in Québec City')).toEqual({ query: term + ' in Québec City', location: 'Québec City', openNow: false })
  })

  it.each([
    ['dentist 94107', '94107'],
    ['coffee shop 10001-1234', '10001-1234'],
    ['pharmacy SW1A 1AA', 'SW1A 1AA'],
    ['laundromat M5V 2T6', 'M5V 2T6'],
  ])('recognizes postal codes in %s', (query, location) => {
    expect(placeIntent(query)).toEqual({ query, location, openNow: false })
  })

  it.each([
    ['dentist near me', 'dentist', false],
    ['dentist nearby', 'dentist', false],
    ['nearest dentist', 'dentist', false],
    ['closest dentist to me', 'dentist', false],
    ['dentist near my location', 'dentist', false],
    ['24-hour dentist', '24-hour dentist', false],
    ['dentist open now', 'dentist', true],
    ['Little Owl hours', 'Little Owl hours', false],
    ['costco opening hours', 'costco hours', false],
  ])('asks for an area for %s', (query, term, openNow) => {
    expect(placeIntent(query)).toMatchObject({ needsLocation: { term, connector: 'near' }, openNow })
  })

  it('keeps hours in the provider query and separates them from the area', () => {
    expect(placeIntent('Little Owl hours near Soho')).toEqual({ query: 'Little Owl hours near Soho', openNow: false })
    expect(placeIntent('Costco in Seattle business hours')).toEqual({
      query: 'Costco in Seattle business hours', location: 'Seattle', openNow: false,
    })
    expect(placeIntent('24 hour pharmacies in Phoenix')).toEqual({
      query: '24 hour pharmacies in Phoenix', location: 'Phoenix', openNow: false,
    })
    expect(placeIntent('pharmacies open now in Phoenix')).toEqual({
      query: 'pharmacies in Phoenix', location: 'Phoenix', openNow: true,
    })
  })

  it.each([
    'dentist salary in NYC', 'calories in pizza near me', 'coffee in a cup', 'parks in Minecraft',
    'definition of physical therapy', 'Costco stock price in USD', 'sushi YouTube near me',
    'bars lyrics in songs', 'review of movie theaters in Chicago', 'nail salon jobs in Chicago',
    '24 hours', 'average sleep hours', 'what are normal working hours', 'dog training near me',
  ])('leaves %s to web search', query => {
    expect(placeIntent(query)).toBeUndefined()
  })
})

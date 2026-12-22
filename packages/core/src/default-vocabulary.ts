import type { SchemaPlaceType } from './schema-types.js';
import type { PlaceSymbol } from './symbols.js';
import type { PlaceType, PlaceTypeGroup, Vocabulary } from './vocabulary.js';

/*
 * The engine's default groups and place types (decision 0010). An instance starts from
 * these, changed by its seed file. The slugs are a contract: never rename one. To change a
 * default, retire its slug and name a replacement.
 *
 * Civic places get groups of their own, because a local wiki has many of them. The search
 * words are English. They help the editor's place type search find "coffee" under Café.
 */

/**
 * The symbol of each default group and place type. One that is not here shows a plain dot,
 * because no symbol says what it is.
 */
const symbols: Readonly<Record<string, PlaceSymbol>> = {
  'food-and-drink': 'restaurant',
  shopping: 'shop',
  'parks-and-outdoors': 'park',
  'civic-and-community': 'civic',
  religion: 'worship',
  'history-and-culture': 'monument',
  education: 'school',
  health: 'health',
  agriculture: 'farm',
  'sports-and-recreation': 'ball-field',
  lodging: 'lodging',
  services: 'tools',
  transportation: 'station',
  restaurant: 'restaurant',
  cafe: 'cafe',
  bar: 'bar',
  bakery: 'shop',
  shop: 'shop',
  grocery: 'shop',
  'hardware-store': 'tools',
  park: 'park',
  playground: 'park',
  trail: 'trail',
  'nature-area': 'park',
  civic: 'civic',
  library: 'library',
  'post-office': 'mail',
  'fire-station': 'civic',
  'community-center': 'civic',
  cemetery: 'cemetery',
  worship: 'worship',
  'historic-building': 'historic-building',
  monument: 'monument',
  museum: 'civic',
  school: 'school',
  college: 'school',
  childcare: 'school',
  clinic: 'health',
  pharmacy: 'health',
  hospital: 'health',
  farm: 'farm',
  'farm-stand': 'farm',
  'grain-elevator': 'farm',
  'sports-field': 'ball-field',
  'swimming-pool': 'water',
  hotel: 'lodging',
  campground: 'tent',
  bank: 'civic',
  'repair-shop': 'tools',
  station: 'station',
};

const groups: PlaceTypeGroup[] = [
  { slug: 'food-and-drink', name: 'Food and drink', plural: 'Food and drink' },
  { slug: 'shopping', name: 'Shopping', plural: 'Shopping' },
  { slug: 'parks-and-outdoors', name: 'Parks and outdoors', plural: 'Parks and outdoors' },
  { slug: 'civic-and-community', name: 'Civic and community', plural: 'Civic and community' },
  { slug: 'religion', name: 'Religion', plural: 'Religion' },
  { slug: 'history-and-culture', name: 'History and culture', plural: 'History and culture' },
  { slug: 'education', name: 'Education', plural: 'Education' },
  { slug: 'health', name: 'Health', plural: 'Health' },
  { slug: 'agriculture', name: 'Agriculture', plural: 'Agriculture' },
  { slug: 'sports-and-recreation', name: 'Sports and recreation', plural: 'Sports and recreation' },
  { slug: 'lodging', name: 'Lodging', plural: 'Lodging' },
  { slug: 'services', name: 'Service' },
  { slug: 'transportation', name: 'Transportation', plural: 'Transportation' },
].map((g) => ({ ...g, ...symbolOf(g.slug) }));

/**
 * The Schema.org type of each default place type, for structured data. It is never narrower
 * than the place type. A place type that is not here, such as a trail, is a plain `Place`.
 */
const schemaTypes: Readonly<Record<string, SchemaPlaceType>> = {
  restaurant: 'Restaurant',
  cafe: 'CafeOrCoffeeShop',
  bar: 'BarOrPub',
  bakery: 'Bakery',
  shop: 'Store',
  grocery: 'GroceryStore',
  'hardware-store': 'HardwareStore',
  park: 'Park',
  playground: 'Playground',
  civic: 'GovernmentBuilding',
  library: 'Library',
  'post-office': 'PostOffice',
  'fire-station': 'FireStation',
  'community-center': 'CivicStructure',
  cemetery: 'Cemetery',
  worship: 'PlaceOfWorship',
  'historic-building': 'LandmarksOrHistoricalBuildings',
  monument: 'LandmarksOrHistoricalBuildings',
  museum: 'Museum',
  theater: 'CivicStructure',
  school: 'School',
  college: 'CollegeOrUniversity',
  childcare: 'ChildCare',
  clinic: 'MedicalClinic',
  pharmacy: 'Pharmacy',
  hospital: 'Hospital',
  'farm-stand': 'Store',
  'sports-field': 'SportsActivityLocation',
  'swimming-pool': 'PublicSwimmingPool',
  gym: 'ExerciseGym',
  'golf-course': 'GolfCourse',
  hotel: 'LodgingBusiness',
  campground: 'Campground',
  bank: 'BankOrCreditUnion',
  'repair-shop': 'LocalBusiness',
  salon: 'BeautySalon',
  office: 'LocalBusiness',
  'gas-station': 'GasStation',
  station: 'CivicStructure',
  parking: 'ParkingFacility',
};

const placeTypes: PlaceType[] = [
  type('restaurant', 'Restaurant', 'food-and-drink', ['diner', 'eatery', 'dining']),
  type('cafe', 'Café', 'food-and-drink', ['coffee', 'coffee shop', 'espresso', 'tea']),
  type('bar', 'Bar', 'food-and-drink', ['pub', 'tavern', 'saloon', 'brewery', 'taproom']),
  type('bakery', 'Bakery', 'food-and-drink', ['bread', 'pastry', 'donuts'], 'Bakeries'),
  type('shop', 'Shop', 'shopping', ['store', 'boutique', 'retail']),
  type('grocery', 'Grocery store', 'shopping', ['supermarket', 'market', 'food store']),
  type('hardware-store', 'Hardware store', 'shopping', ['tools', 'lumber', 'feed store']),
  type('park', 'Park', 'parks-and-outdoors', ['green', 'commons', 'square']),
  type('playground', 'Playground', 'parks-and-outdoors', ['play area', 'swings']),
  type('trail', 'Trail', 'parks-and-outdoors', ['path', 'hiking', 'walking', 'bike path']),
  type('nature-area', 'Nature area', 'parks-and-outdoors', [
    'preserve',
    'woods',
    'wetland',
    'prairie',
  ]),
  type('civic', 'Civic building', 'civic-and-community', [
    'city hall',
    'town hall',
    'village hall',
    'courthouse',
    'government',
  ]),
  type('library', 'Library', 'civic-and-community', ['books', 'reading room'], 'Libraries'),
  type('post-office', 'Post office', 'civic-and-community', ['mail', 'postal']),
  type('fire-station', 'Fire station', 'civic-and-community', ['firehouse', 'fire department']),
  type('community-center', 'Community center', 'civic-and-community', [
    'hall',
    'meeting hall',
    'grange',
    'senior center',
  ]),
  type('cemetery', 'Cemetery', 'civic-and-community', ['graveyard', 'burial ground'], 'Cemeteries'),
  type(
    'worship',
    'Place of worship',
    'religion',
    ['church', 'chapel', 'mosque', 'synagogue', 'temple', 'meeting house'],
    'Places of worship',
  ),
  type('historic-building', 'Historic building', 'history-and-culture', [
    'landmark',
    'historic house',
    'old building',
  ]),
  type(
    'monument',
    'Statue or monument',
    'history-and-culture',
    ['statue', 'memorial', 'marker', 'plaque'],
    'Statues and monuments',
  ),
  type('museum', 'Museum', 'history-and-culture', ['exhibit', 'historical society', 'collection']),
  type('theater', 'Theater', 'history-and-culture', [
    'cinema',
    'movie theater',
    'stage',
    'opera house',
  ]),
  type('school', 'School', 'education', ['elementary', 'high school', 'middle school', 'academy']),
  type('college', 'College', 'education', ['university', 'community college', 'campus']),
  type('childcare', 'Childcare', 'education', ['daycare', 'preschool', 'nursery'], 'Childcare'),
  type('clinic', 'Clinic', 'health', ['doctor', 'medical', 'dentist', 'urgent care']),
  type('pharmacy', 'Pharmacy', 'health', ['drugstore', 'chemist'], 'Pharmacies'),
  type('hospital', 'Hospital', 'health', ['emergency room', 'medical center']),
  type('farm', 'Farm', 'agriculture', ['ranch', 'orchard', 'dairy', 'homestead']),
  type('farm-stand', 'Farm stand', 'agriculture', ['produce stand', 'farmers market', 'u-pick']),
  type('grain-elevator', 'Grain elevator', 'agriculture', ['elevator', 'silo', 'co-op']),
  type('sports-field', 'Sports field', 'sports-and-recreation', [
    'ball field',
    'diamond',
    'stadium',
    'court',
  ]),
  type('swimming-pool', 'Swimming pool', 'sports-and-recreation', [
    'pool',
    'swimming',
    'aquatic center',
  ]),
  type('gym', 'Gym', 'sports-and-recreation', ['fitness', 'fitness center']),
  type('golf-course', 'Golf course', 'sports-and-recreation', ['golf', 'country club']),
  type('hotel', 'Hotel', 'lodging', ['motel', 'inn', 'bed and breakfast', 'lodge']),
  type('campground', 'Campground', 'lodging', ['camping', 'rv park', 'campsite']),
  type('bank', 'Bank', 'services', ['credit union', 'atm']),
  type('repair-shop', 'Repair shop', 'services', ['auto repair', 'garage', 'mechanic']),
  type('salon', 'Salon', 'services', ['barber', 'hair', 'beauty']),
  type('office', 'Office', 'services', ['business', 'insurance', 'real estate', 'law office']),
  type('gas-station', 'Gas station', 'transportation', ['fuel', 'filling station']),
  type('station', 'Station', 'transportation', [
    'train station',
    'depot',
    'bus station',
    'bus stop',
  ]),
  type('parking', 'Parking', 'transportation', ['parking lot', 'garage'], 'Parking'),
];

function type(
  slug: string,
  name: string,
  group: string,
  terms: string[],
  plural?: string,
): PlaceType {
  const schemaType = schemaTypes[slug];
  return {
    slug,
    name,
    group,
    terms,
    ...(plural === undefined ? {} : { plural }),
    ...(schemaType === undefined ? {} : { schemaType }),
    ...symbolOf(slug),
  };
}

function symbolOf(slug: string): { symbol?: PlaceSymbol } {
  const symbol = symbols[slug];
  return symbol === undefined ? {} : { symbol };
}

export const DEFAULT_VOCABULARY: Vocabulary = {
  areas: [],
  groups,
  placeTypes,
  eventCategories: [],
  tags: [],
};

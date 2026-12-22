/**
 * The Schema.org types that a place type can have in the structured data of its places. Every
 * one is a kind of `Place` in the published Schema.org vocabulary. A place type without one
 * counts as a plain `Place`.
 */
export const SCHEMA_PLACE_TYPES = [
  'Airport',
  'AutoRepair',
  'Bakery',
  'BankOrCreditUnion',
  'BarOrPub',
  'BeautySalon',
  'BedAndBreakfast',
  'BodyOfWater',
  'Brewery',
  'Bridge',
  'BusStation',
  'CafeOrCoffeeShop',
  'Campground',
  'Cemetery',
  'ChildCare',
  'Church',
  'CityHall',
  'CivicStructure',
  'CollegeOrUniversity',
  'Courthouse',
  'Dentist',
  'ElementarySchool',
  'EntertainmentBusiness',
  'EventVenue',
  'ExerciseGym',
  'FireStation',
  'GasStation',
  'GolfCourse',
  'GovernmentBuilding',
  'GroceryStore',
  'HairSalon',
  'HardwareStore',
  'HighSchool',
  'Hospital',
  'Hotel',
  'LandmarksOrHistoricalBuildings',
  'Library',
  'LocalBusiness',
  'LodgingBusiness',
  'MedicalClinic',
  'MiddleSchool',
  'MovieTheater',
  'Museum',
  'Park',
  'ParkingFacility',
  'PerformingArtsTheater',
  'Pharmacy',
  'PlaceOfWorship',
  'Playground',
  'PoliceStation',
  'PostOffice',
  'Preschool',
  'PublicSwimmingPool',
  'Restaurant',
  'School',
  'SportsActivityLocation',
  'StadiumOrArena',
  'Store',
  'TouristAttraction',
  'TrainStation',
  'Winery',
] as const;

export type SchemaPlaceType = (typeof SCHEMA_PLACE_TYPES)[number];

export function isSchemaPlaceType(value: unknown): value is SchemaPlaceType {
  return typeof value === 'string' && (SCHEMA_PLACE_TYPES as readonly string[]).includes(value);
}

/** A type in words, for a menu: "BankOrCreditUnion" becomes "Bank or credit union". */
export function schemaTypeLabel(type: SchemaPlaceType): string {
  const words = type.replace(/(?<!^)([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

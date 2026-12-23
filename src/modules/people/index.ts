export { peopleRoutes } from './routes/people.ts';
export { findPrincipal } from './repo/principal.ts';
export { titlesOfSpecialties, unknownSpecialties } from './service/extras.ts';
export { manageable } from './service/people.ts';
export {
  insertPerson, membershipOf, namesOf, peopleOff, peopleWithRole, setMemberships, staffOfService,
  type Membership, type Person, type StaffRef,
} from './repo/people.ts';

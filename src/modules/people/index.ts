export { peopleRoutes } from './routes/people.ts';
export { findPrincipal } from './repo/principal.ts';
export { titlesOfSpecialties, unknownSpecialties } from './service/extras.ts';
export { manageable } from './service/people.ts';
export { connectLeaving, type LeavingPort } from './service/leaving.ts';
export { connectMoving, type MovingPort } from './service/moving.ts';
export {
  insertPerson, listPeople, lockPresence, membershipOf, namesOf, peopleWithRole, setMemberships, staffOfService, TURNED_OFF,
  type Membership, type Person, type StaffRef,
} from './repo/people.ts';

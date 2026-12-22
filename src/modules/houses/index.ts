export { housesRoutes } from './routes/houses.ts';
export { resolveHouse, housesInText, streetsInText, type HouseInText } from './service/houses.ts';
export { syncHousesFrom } from './service/registry.ts';
export { houseBrief, houseExists } from './repo/houses.ts';
export { houseByExternal } from './repo/registry.ts';
export { houseTokens, normalizeAddress } from './service/address.ts';
export { serviceOfHouse } from './repo/services.ts';

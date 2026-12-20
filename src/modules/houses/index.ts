export { housesRoutes } from './routes/houses.ts';
export { resolveHouse, housesInText, houseForLabel, type HouseInText } from './service/houses.ts';
export { syncHousesFrom } from './service/registry.ts';
export { houseExists, houseAddresses } from './repo/houses.ts';
export { houseByExternal } from './repo/registry.ts';
export { houseTokens, normalizeAddress } from './service/address.ts';
export { serviceOfHouse } from './repo/services.ts';

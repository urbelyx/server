// Соединяет настройки и службы с заявками: выключили раздачу предложениями — выданные предложения отзываются сразу.
import { connectDeliveryOff } from '../modules/services/index.ts';
import { connectOffersOff } from '../modules/settings/index.ts';
import { withdrawSwitchedOff } from '../modules/tasks/index.ts';

export function connectOfferSwitches(): void {
  connectOffersOff((db, me) => withdrawSwitchedOff(db, me.orgId, me.userId, null));
  connectDeliveryOff((db, me, serviceId) => withdrawSwitchedOff(db, me.orgId, me.userId, serviceId));
}

// What email does when another module says something happened. Loaded by the package entry, so any process that creates or changes
// an order through the API has it (api/tests/hooks.test.ts checks the listener is there once everything is loaded).
import { giftCardsIssued } from '@shopnex/gift-cards'
import { orderEvent } from '@shopnex/orders'
import { notify, notifyGiftCards } from './notifications'

// Queues the emails an order event sends, inside the transaction that changed the order
orderEvent.on('email.notifications', (conn, { shopId, event, load, refund }) =>
  notify(conn, shopId, event, load, refund),
)

// Delivers newly issued gift card codes to the buyer once the purchase order is paid
giftCardsIssued.on('email.gift-cards', (conn, payload) => notifyGiftCards(conn, payload))

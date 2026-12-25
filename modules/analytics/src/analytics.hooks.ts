import { checkoutCompleted } from '@shopnex/cart'
import { orderEvent } from '@shopnex/orders'
import { checkoutPlaced, orderPaid } from './analytics'

checkoutCompleted.on('analytics.checkout', (conn, { shopId, cartId, orderId }) =>
  checkoutPlaced(shopId, cartId, orderId, conn),
)

orderEvent.on('analytics.purchase', async (conn, { shopId, event, load }) => {
  if (event === 'order.paid') await orderPaid(shopId, load, conn)
})

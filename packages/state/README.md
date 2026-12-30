# @bharat-saas-kit/state

Generic declarative role-gated state machines, KDS order & human-approval workflow presets, and an atomic in-memory IST daily token queue mirroring the PostgreSQL RPC.

## Install

```bash
npm install @bharat-saas-kit/state
```

## Usage

```ts
import {
  createStateMachine,
  createOrderStateMachine,
  createApprovalWorkflowMachine,
  createIstTokenQueue,
} from "@bharat-saas-kit/state";

const orderSm = createOrderStateMachine();
orderSm.canTransition("PENDING_PAYMENT", "RECEIVED", "payment_webhook"); // { allowed: true }
orderSm.canTransition("PREPARING", "CANCELLED", "kitchen"); // { allowed: false, ... }

const wf = createApprovalWorkflowMachine();
wf.canTransition("PENDING_APPROVAL", "SUBMITTED", "OWNER"); // { allowed: false, ... }
wf.canTransition("PENDING_APPROVAL", "SUBMITTED", "OWNER", {
  approvedAt: new Date(),
  approvedByUserId: "u_owner",
}); // { allowed: true }

const queue = createIstTokenQueue();
queue.registerOrder({ id: "ord_1", tenantId: "t_1", expectedAmountPaise: 5500 });
queue.confirmPayment({ orderId: "ord_1", eventId: "evt_1", paymentRef: "pay_1", amountPaise: 5500 });
// Assigns token #1 in IST; duplicate eventId is idempotent; wrong amount returns AMOUNT_MISMATCH
```

## License

MIT

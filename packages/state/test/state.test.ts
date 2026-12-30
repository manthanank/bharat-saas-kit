import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createApprovalWorkflowMachine,
  createIstTokenQueue,
  createOrderStateMachine,
  shouldCancelReminders,
} from "@bharat-saas-kit/state";

describe("@bharat-saas-kit/state", () => {
  it("enforces order KDS role transitions", () => {
    const sm = createOrderStateMachine();
    assert.equal(sm.canTransition("PENDING_PAYMENT", "RECEIVED", "payment_webhook").allowed, true);
    assert.equal(sm.canTransition("PENDING_PAYMENT", "RECEIVED", "kitchen").allowed, false);
    assert.equal(sm.canTransition("PREPARING", "CANCELLED", "kitchen").allowed, false);
    assert.equal(sm.canTransition("PREPARING", "CANCELLED", "owner").allowed, true);
    assert.equal(sm.canTransition("COMPLETED", "READY", "owner").allowed, false);
  });

  it("enforces human approval gate on workflow submission", () => {
    const wf = createApprovalWorkflowMachine();
    assert.equal(wf.canTransition("PENDING_APPROVAL", "SUBMITTED", "OWNER").allowed, false);
    assert.equal(
      wf.canTransition("PENDING_APPROVAL", "SUBMITTED", "OWNER", {
        approvedAt: "2026-12-30T05:00:00Z",
        approvedByUserId: "u_owner",
      }).allowed,
      true,
    );
    assert.equal(wf.canTransition("SUBMITTED", "WON", "WHATSAPP_OWNER").allowed, false);
    assert.equal(shouldCancelReminders("SUBMITTED"), true);
    assert.equal(shouldCancelReminders("IN_PROGRESS"), false);
  });

  it("confirms payments idempotently, checks exact paise, and resets tokens at IST midnight", () => {
    const queue = createIstTokenQueue();
    queue.registerOrder({ id: "o1", tenantId: "t1", expectedAmountPaise: 5500 });
    queue.registerOrder({ id: "o2", tenantId: "t1", expectedAmountPaise: 3000 });
    queue.registerOrder({ id: "o3", tenantId: "t1", expectedAmountPaise: 2000 });
    queue.cancelOrder("o3");

    const mismatch = queue.confirmPayment({
      orderId: "o1",
      eventId: "e_bad",
      paymentRef: "p_bad",
      amountPaise: 5400,
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.code, "AMOUNT_MISMATCH");

    const beforeMidnight = new Date("2026-12-28T18:29:59Z"); // 23:59:59 IST
    const first = queue.confirmPayment({
      orderId: "o1",
      eventId: "e1",
      paymentRef: "p1",
      amountPaise: 5500,
      now: beforeMidnight,
    });
    assert.equal(first.ok, true);
    if (first.ok) {
      assert.equal(first.duplicate, false);
      assert.equal(first.order.tokenNumber, 1);
      assert.equal(first.order.businessDate, "2026-12-28");
    }

    const replay = queue.confirmPayment({
      orderId: "o1",
      eventId: "e1",
      paymentRef: "p1",
      amountPaise: 5500,
      now: beforeMidnight,
    });
    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.duplicate, true);
      assert.equal(replay.order.tokenNumber, 1);
    }

    const afterMidnight = new Date("2026-12-28T18:30:00Z"); // 00:00:00 IST next day!
    const nextDay = queue.confirmPayment({
      orderId: "o2",
      eventId: "e2",
      paymentRef: "p2",
      amountPaise: 3000,
      now: afterMidnight,
    });
    assert.equal(nextDay.ok, true);
    if (nextDay.ok) {
      assert.equal(nextDay.order.tokenNumber, 1);
      assert.equal(nextDay.order.businessDate, "2026-12-29");
    }

    const cancelled = queue.confirmPayment({
      orderId: "o3",
      eventId: "e3",
      paymentRef: "p3",
      amountPaise: 2000,
    });
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) assert.equal(cancelled.code, "NOT_PAYABLE");
  });
});

import { getIstDateString } from "@bharat-saas-kit/ist";

// -----------------------------------------------------------------------------
// Generic Role-Gated State Machine
// -----------------------------------------------------------------------------

export interface TransitionContext<TState extends string, TActor extends string, TMeta = undefined> {
  from: TState;
  to: TState;
  actor: TActor;
  meta: TMeta;
}

export interface TransitionResult {
  allowed: boolean;
  reason?: string;
}

export interface StateMachineConfig<TState extends string, TActor extends string, TMeta = undefined> {
  transitions: Record<TState, readonly TState[]>;
  guard?: (ctx: TransitionContext<TState, TActor, TMeta>) => TransitionResult;
}

export interface StateMachine<TState extends string, TActor extends string, TMeta = undefined> {
  canTransition(from: TState, to: TState, actor: TActor, meta?: TMeta): TransitionResult;
  allowedNext(from: TState): readonly TState[];
}

export function createStateMachine<
  TState extends string,
  TActor extends string,
  TMeta = undefined,
>(config: StateMachineConfig<TState, TActor, TMeta>): StateMachine<TState, TActor, TMeta> {
  return {
    allowedNext(from: TState): readonly TState[] {
      return Object.hasOwn(config.transitions, from) ? config.transitions[from] : [];
    },
    canTransition(from: TState, to: TState, actor: TActor, meta?: TMeta): TransitionResult {
      const next = Object.hasOwn(config.transitions, from) ? config.transitions[from] : [];
      if (!next.includes(to)) {
        return {
          allowed: false,
          reason: `Illegal transition from '${from}' to '${to}'.`,
        };
      }
      if (config.guard) {
        return config.guard({ from, to, actor, meta: meta as TMeta });
      }
      return { allowed: true };
    },
  };
}

// -----------------------------------------------------------------------------
// Preset 1: Restaurant / Street-Food KDS Order Lifecycle
// -----------------------------------------------------------------------------

export type OrderStatus =
  | "PENDING_PAYMENT"
  | "RECEIVED"
  | "PREPARING"
  | "READY"
  | "COMPLETED"
  | "CANCELLED"
  | "EXPIRED";

export type OrderActor = "owner" | "manager" | "cashier" | "kitchen" | "payment_webhook" | "system";

export function createOrderStateMachine() {
  return createStateMachine<OrderStatus, OrderActor>({
    transitions: {
      PENDING_PAYMENT: ["RECEIVED", "CANCELLED", "EXPIRED"],
      RECEIVED: ["PREPARING", "CANCELLED"],
      PREPARING: ["READY", "CANCELLED"],
      READY: ["COMPLETED", "CANCELLED"],
      COMPLETED: [],
      CANCELLED: [],
      EXPIRED: [],
    },
    guard({ from, to, actor }) {
      if (actor === "payment_webhook") {
        if (from === "PENDING_PAYMENT" && to === "RECEIVED") return { allowed: true };
        return { allowed: false, reason: "Payment webhook can only confirm PENDING_PAYMENT orders." };
      }
      if (to === "EXPIRED") {
        return actor === "system"
          ? { allowed: true }
          : { allowed: false, reason: "Only the system expiry job can expire unpaid orders." };
      }
      if (to === "CANCELLED") {
        return actor === "owner" || actor === "manager"
          ? { allowed: true }
          : { allowed: false, reason: "Only owners or managers can cancel orders." };
      }
      if (from === "PENDING_PAYMENT" && to === "RECEIVED") {
        return actor === "owner" || actor === "manager" || actor === "cashier"
          ? { allowed: true }
          : { allowed: false, reason: "Unpaid orders require payment verification first." };
      }
      return { allowed: true };
    },
  });
}

// -----------------------------------------------------------------------------
// Preset 2: Human-in-the-Loop Approval Workflow (e.g. Tender / Compliance Bids)
// -----------------------------------------------------------------------------

export type WorkflowStatus =
  | "NEW"
  | "IN_PROGRESS"
  | "PENDING_APPROVAL"
  | "SUBMITTED"
  | "WON"
  | "LOST"
  | "SKIPPED";

export type WorkflowActor = "ADMIN" | "OWNER" | "STAFF" | "WHATSAPP_OWNER" | "SYSTEM";

export interface ApprovalMeta {
  approvedAt?: Date | string | null;
  approvedByUserId?: string | null;
}

export function createApprovalWorkflowMachine() {
  return createStateMachine<WorkflowStatus, WorkflowActor, ApprovalMeta | undefined>({
    transitions: {
      NEW: ["IN_PROGRESS", "SKIPPED"],
      IN_PROGRESS: ["PENDING_APPROVAL", "SKIPPED"],
      PENDING_APPROVAL: ["SUBMITTED", "IN_PROGRESS", "SKIPPED"],
      SUBMITTED: ["WON", "LOST"],
      WON: [],
      LOST: [],
      SKIPPED: ["IN_PROGRESS"],
    },
    guard({ to, actor, meta }) {
      if (to === "SUBMITTED") {
        const hasApprover = typeof meta?.approvedByUserId === "string" && meta.approvedByUserId.trim().length > 0;
        const approvedMs =
          meta?.approvedAt instanceof Date
            ? meta.approvedAt.getTime()
            : typeof meta?.approvedAt === "string" && meta.approvedAt.trim().length > 0
              ? Date.parse(meta.approvedAt)
              : Number.NaN;
        if (!hasApprover || !Number.isFinite(approvedMs)) {
          return {
            allowed: false,
            reason: "Explicit human approval (approvedAt + approvedByUserId) is required before SUBMITTED.",
          };
        }
      }
      if ((to === "WON" || to === "LOST") && actor === "WHATSAPP_OWNER") {
        return {
          allowed: false,
          reason: "WON/LOST outcomes must be recorded via the authenticated dashboard.",
        };
      }
      return { allowed: true };
    },
  });
}

export function shouldCancelReminders(status: WorkflowStatus): boolean {
  return status === "SUBMITTED" || status === "SKIPPED" || status === "WON" || status === "LOST";
}

// -----------------------------------------------------------------------------
// In-Memory Atomic IST Daily Token Queue & Idempotent Payment Confirmation
// Mirrors the PostgreSQL `confirm_upi_payment` RPC for tests & local demo mode.
// -----------------------------------------------------------------------------

export interface QueueOrderRecord {
  id: string;
  tenantId: string;
  expectedAmountPaise: number;
  status: "PENDING_PAYMENT" | "PREPARING" | "READY" | "COMPLETED" | "CANCELLED" | "EXPIRED";
  paymentStatus: "UNPAID" | "PAID" | "FAILED" | "REFUNDED";
  tokenNumber: number | null;
  businessDate: string | null;
  paymentRef: string | null;
  paidAt: string | null;
}

export type ConfirmPaymentOutcome =
  | { ok: true; duplicate: boolean; order: QueueOrderRecord }
  | {
      ok: false;
      code: "NOT_FOUND" | "AMOUNT_MISMATCH" | "NOT_PAYABLE" | "EVENT_ID_ORDER_MISMATCH";
      error: string;
    };

export interface IstTokenQueue {
  registerOrder(params: { id: string; tenantId: string; expectedAmountPaise: number }): QueueOrderRecord;
  cancelOrder(orderId: string): boolean;
  confirmPayment(params: {
    orderId: string;
    eventId: string;
    paymentRef: string;
    amountPaise: number;
    now?: Date;
  }): ConfirmPaymentOutcome;
  nextToken(tenantId: string, now?: Date): { businessDate: string; tokenNumber: number };
  getOrder(orderId: string): QueueOrderRecord | undefined;
}

export function createIstTokenQueue(): IstTokenQueue {
  const orders = new Map<string, QueueOrderRecord>();
  const processedEvents = new Map<string, { orderId: string; status: string }>();
  const counters = new Map<string, number>(); // key: `${tenantId}:${YYYY-MM-DD}`

  function nextToken(tenantId: string, now: Date = new Date()) {
    const businessDate = getIstDateString(now);
    const key = `${tenantId}:${businessDate}`;
    const tokenNumber = (counters.get(key) ?? 0) + 1;
    counters.set(key, tokenNumber);
    return { businessDate, tokenNumber };
  }

  return {
    registerOrder({ id, tenantId, expectedAmountPaise }) {
      if (!Number.isSafeInteger(expectedAmountPaise) || expectedAmountPaise <= 0) {
        throw new RangeError("expectedAmountPaise must be a positive safe integer");
      }
      const record: QueueOrderRecord = {
        id,
        tenantId,
        expectedAmountPaise,
        status: "PENDING_PAYMENT",
        paymentStatus: "UNPAID",
        tokenNumber: null,
        businessDate: null,
        paymentRef: null,
        paidAt: null,
      };
      orders.set(id, record);
      return { ...record };
    },

    cancelOrder(orderId) {
      const order = orders.get(orderId);
      if (!order || order.status === "COMPLETED") return false;
      order.status = "CANCELLED";
      return true;
    },

    confirmPayment({ orderId, eventId, paymentRef, amountPaise, now = new Date() }) {
      const priorEvent = processedEvents.get(eventId);
      if (priorEvent) {
        if (priorEvent.orderId !== orderId) {
          return {
            ok: false,
            code: "EVENT_ID_ORDER_MISMATCH",
            error: `Event ID '${eventId}' was already processed for a different order`,
          };
        }
        const existing = orders.get(orderId);
        if (!existing) {
          return { ok: false, code: "NOT_FOUND", error: `Order not found: ${orderId}` };
        }
        if (priorEvent.status !== "CONFIRMED") {
          return {
            ok: false,
            code: "NOT_PAYABLE",
            error: `Event ID '${eventId}' was previously recorded as ${priorEvent.status}`,
          };
        }
        return { ok: true, duplicate: true, order: { ...existing } };
      }

      const order = orders.get(orderId);
      if (!order) {
        return { ok: false, code: "NOT_FOUND", error: `Order not found: ${orderId}` };
      }

      if (order.paymentStatus === "PAID") {
        processedEvents.set(eventId, { orderId: order.id, status: "CONFIRMED" });
        return { ok: true, duplicate: true, order: { ...order } };
      }

      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise !== order.expectedAmountPaise) {
        return {
          ok: false,
          code: "AMOUNT_MISMATCH",
          error: `Amount mismatch: expected ${order.expectedAmountPaise}, got ${amountPaise}`,
        };
      }

      if (order.status === "CANCELLED" || order.paymentStatus === "REFUNDED") {
        return {
          ok: false,
          code: "NOT_PAYABLE",
          error: `Order is in non-payable state: ${order.status}`,
        };
      }

      const { businessDate, tokenNumber } = nextToken(order.tenantId, now);
      order.businessDate = businessDate;
      order.tokenNumber = tokenNumber;
      order.paymentStatus = "PAID";
      order.status = "PREPARING";
      order.paymentRef = paymentRef;
      order.paidAt = now.toISOString();
      processedEvents.set(eventId, { orderId: order.id, status: "CONFIRMED" });

      return { ok: true, duplicate: false, order: { ...order } };
    },

    nextToken,

    getOrder(orderId) {
      const o = orders.get(orderId);
      return o ? { ...o } : undefined;
    },
  };
}

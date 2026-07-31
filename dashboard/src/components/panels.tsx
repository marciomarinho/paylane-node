import type { ReactNode } from 'react';
import { amount, timeAgo } from '@/lib/format';
import type {
  AccountRow,
  BatchRow,
  Guarantees,
  JournalLine,
  MoneyFlow,
  PaymentRow,
  Track,
  TrialBalance,
} from '@/lib/types';
import type { FeedEvent } from './useLiveEvents';

export function PanelHead({
  colour,
  title,
  caption,
  right,
}: {
  colour?: string;
  title: string;
  caption?: string;
  right?: ReactNode;
}): ReactNode {
  return (
    <div className="panel-h">
      <span className="tick" style={colour ? { background: colour } : undefined} />
      <h2>{title}</h2>
      {caption !== undefined && <span className="cap">{caption}</span>}
      {right !== undefined && <span className="right">{right}</span>}
    </div>
  );
}

function Money({ minor }: { minor: number }): ReactNode {
  return (
    <>
      <span className="cur">A$</span>
      {amount(minor)}
    </>
  );
}

/** The money-flow rail: what came in, what we kept, what went out, what is still owed. */
export function MoneyRail({ money, trial }: { money: MoneyFlow; trial: TrialBalance }): ReactNode {
  return (
    <section className="rail" data-testid="money-rail">
      <div className="flow">
        <div className="stat" data-testid="stat" data-metric="money-in">
          <div className="lbl">MONEY IN</div>
          <div className="val num">
            <Money minor={money.inMinor} />
          </div>
          <div className="sub">captured · scheme receivable</div>
        </div>
        <div className="pipe fee">
          <div className="duct">
            <i />
            <i />
          </div>
          <div className="tag">
            platform fees <b>−A${amount(money.feeMinor)}</b> · 2.9% + 30¢
          </div>
        </div>
        <div className="stat" data-testid="stat" data-metric="paid-out">
          <div className="lbl">PAID OUT</div>
          <div className="val num">
            <Money minor={money.paidMinor} />
          </div>
          <div className="sub">settled to merchant cash</div>
        </div>
        <div className="pipe">
          <div className="duct">
            <i />
          </div>
          <div className="tag">
            nightly batch <b>02:00</b> · or on demand
          </div>
        </div>
        <div className="stat" data-testid="stat" data-metric="owed">
          <div className="lbl">OWED TO MERCHANTS</div>
          <div className="val num">
            <Money minor={money.owedMinor} />
          </div>
          <div className="sub">merchant payable · clears on payout</div>
        </div>
      </div>

      <div className={`seal${trial.balanced ? '' : ' broken'}`}>
        <div className="ring">{trial.balanced ? '✓' : '!'}</div>
        <div>
          <h3>
            {trial.balanced ? 'Books balance — ' : 'BOOKS DO NOT BALANCE — '}
            <span className={trial.balanced ? 'ok num' : 'bad num'}>
              A${amount(Math.abs(trial.totalMinor))} unaccounted
            </span>
          </h3>
          <p>
            Trial balance recomputed from the append-only journal on every read.{' '}
            <span className="mono" style={{ fontSize: '10px' }}>
              Σ all account balances = 0 · enforced in the domain and by a deferred DB trigger
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}

function TrackNodes({ track }: { track: Track }): ReactNode {
  return (
    <div className="track">
      {track.map((node, index) => (
        <span key={index} style={{ display: 'contents' }}>
          {index > 0 && (
            <span
              className={`ln${track[index - 1] === 'done' && node !== 'empty' ? ' done' : ''}`}
            />
          )}
          <span className={`nd${node === 'empty' ? '' : ` ${node}`}`} />
        </span>
      ))}
    </div>
  );
}

export function PaymentsPanel({
  payments,
  now,
  reachable,
}: {
  payments: PaymentRow[];
  now: number;
  reachable: boolean;
}): ReactNode {
  return (
    <div className="panel">
      <PanelHead
        title="Payment lifecycle"
        caption="CREATED → AUTHORIZED → CAPTURED → SETTLED"
        right={`${String(payments.length)} payments`}
      />
      {!reachable ? (
        <p className="empty">payment-api is unreachable.</p>
      ) : payments.length === 0 ? (
        <p className="empty">
          No payments yet. Run <code>./scripts/demo.sh</code> to move some money through, or POST to{' '}
          <code>/payments</code> with an <code>Idempotency-Key</code>.
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>PAYMENT</th>
                <th>MERCHANT</th>
                <th className="amt">AMOUNT</th>
                <th>STATE MACHINE</th>
                <th />
                <th className="when">WHEN</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => (
                <tr key={payment.id} data-testid="payment-row" data-status={payment.status}>
                  <td className="id">{payment.handle}</td>
                  <td>{payment.merchant}</td>
                  <td className="amt">
                    A${amount(payment.amountMinor)}
                    <small>
                      {payment.feeMinor === null ? '—' : `fee A$${amount(payment.feeMinor)}`}
                    </small>
                  </td>
                  <td>
                    <TrackNodes track={payment.track} />
                  </td>
                  <td>
                    <span className={`st ${payment.status.toLowerCase()}`}>{payment.status}</span>
                  </td>
                  <td className="when">{timeAgo(payment.createdAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function EventFeedPanel({
  events,
  connected,
}: {
  events: FeedEvent[];
  connected: boolean;
}): ReactNode {
  return (
    <div className="panel">
      <PanelHead
        colour="var(--teal)"
        title="Event pipeline"
        caption="outbox → SNS → SQS → worker"
        right={connected ? 'live · SSE' : 'reconnecting…'}
      />
      {events.length === 0 ? (
        <p className="empty">
          Waiting for events. Every line below is streamed from the services over Server-Sent Events
          as it happens — nothing here is simulated.
        </p>
      ) : (
        <div className="feed" data-testid="event-feed">
          {events.map((event) => (
            <div key={event.key} className={`ev${event.fresh ? ' isnew' : ''}`}>
              <span className="t">
                {new Date(event.at).toLocaleTimeString('en-AU', { hour12: false })}
              </span>
              <span className={`src ${event.source}`}>[{event.source}]</span>
              <span className="msg">{event.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SettlementPanel({
  batches,
  reachable,
}: {
  batches: BatchRow[];
  reachable: boolean;
}): ReactNode {
  return (
    <div className="panel">
      <PanelHead
        colour="var(--violet)"
        title="Settlement & reconciliation"
        right="invariant: payments − fees = payout"
      />
      {!reachable ? (
        <p className="empty">settlement-worker is unreachable.</p>
      ) : batches.length === 0 ? (
        <p className="empty">
          No batches yet. Captures land as pending items and batch on the nightly run, or now via{' '}
          <code>POST /settlements/run</code>.
        </p>
      ) : (
        batches.map((batch) => (
          <div className="batch" key={batch.id} data-testid="batch" data-status={batch.status}>
            <div className="batch-h">
              <span className="id">batch #{batch.id}</span>
              <span className="mer">{batch.merchantHandle}</span>
              <span className={`st ${batch.status.toLowerCase()}`}>{batch.status}</span>
            </div>
            <div className="eq">
              A${amount(batch.grossMinor)} − A${amount(batch.feeMinor)} fees ={' '}
              <b>A${amount(batch.payoutMinor)}</b>{' '}
              {batch.reconciles ? (
                <span className="ok">✓ paid out</span>
              ) : (
                <span className="bad">parked</span>
              )}
            </div>
            {!batch.reconciles && (
              <p className="note">
                <em>Reconciliation failed</em> — the batch was parked instead of paid out. A
                recorded fee that disagrees with the fee policy stops the money rather than moving
                an amount nobody can explain.
              </p>
            )}
          </div>
        ))
      )}
    </div>
  );
}

export function LedgerPanel({
  accounts,
  trial,
  journal,
  reachable,
}: {
  accounts: AccountRow[];
  trial: TrialBalance;
  journal: JournalLine[];
  reachable: boolean;
}): ReactNode {
  return (
    <div className="panel">
      <PanelHead
        colour="var(--gold)"
        title="Double-entry ledger"
        right="append-only · SERIALIZABLE"
      />
      {!reachable ? (
        <p className="empty">ledger is unreachable.</p>
      ) : (
        <>
          {accounts.map((account) => (
            <div className="acct" key={account.code} data-testid="account" data-code={account.code}>
              <span className="nm">{account.code}</span>
              <span className="side">{account.side}</span>
              <span className={`bal ${account.drcr}`}>
                A${amount(Math.abs(account.balanceMinor))}
              </span>
            </div>
          ))}
          <div
            className={`trial${trial.balanced ? '' : ' broken'}`}
            data-testid="trial-balance"
            data-balanced={String(trial.balanced)}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d={trial.balanced ? 'M2 7.5L5.5 11L12 3.5' : 'M3 3L11 11M11 3L3 11'}
                fill="none"
                stroke={trial.balanced ? '#3DDC97' : '#FF6B7A'}
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            <span className="num">
              A${amount(trial.debitMinor)} in = A${amount(trial.creditMinor)} out — the books{' '}
              {trial.balanced ? 'balance' : "DON'T balance"}
            </span>
          </div>
          <div className="jtail">
            {journal.length === 0 ? (
              <div className="jl">no journal entries yet</div>
            ) : (
              journal.map((entry) => (
                <div className="jl" key={entry.id}>
                  <b>J-{String(entry.id).padStart(4, '0')}</b> {entry.description} · A$
                  {amount(entry.totalMinor)} across {entry.legs} legs
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The guarantees panel: live counters lifted from the services' Prometheus registries.
 *
 * This is the panel that makes the design's promises checkable instead of asserted. Every number
 * here is an event the system actually handled — a replay served without a second charge, a
 * redelivered message swallowed, a batch parked rather than paid.
 */
export function GuaranteesPanel({ guarantees }: { guarantees: Guarantees }): ReactNode {
  const rows: { n: number; label: string; why: string; warn?: boolean }[] = [
    {
      n: guarantees.idempotentReplays,
      label: 'idempotent replays served',
      why: 'cached response · no double charge',
    },
    {
      n: guarantees.idempotencyConflicts,
      label: 'keys reused with a different body',
      why: '409 · refused, not overwritten',
      warn: true,
    },
    {
      n: guarantees.duplicatesSwallowed,
      label: 'redeliveries deduped',
      why: 'at-least-once → effectively-once',
    },
    {
      n: guarantees.outboxPublished,
      label: 'outbox rows published',
      why: `${String(guarantees.outboxFailures)} failed · retried next tick`,
    },
    {
      n: guarantees.batchesSuspended,
      label: 'batches parked on reconciliation',
      why: `${String(guarantees.batchesSettled)} settled clean`,
      warn: true,
    },
  ];

  return (
    <div className="panel">
      <PanelHead colour="var(--green)" title="Guarantees, live" right="counters · /metrics" />
      <div className="guards">
        {rows.map((row) => (
          <div className="guard" key={row.label} data-testid="guarantee">
            <span className={`n${row.n === 0 ? ' zero' : row.warn === true ? ' warn' : ''}`}>
              {row.n}
            </span>
            <span className="lbl">{row.label}</span>
            <span className="why">{row.why}</span>
          </div>
        ))}
      </div>
      <div className="guards-note">
        <b>These are counters, not claims.</b> Each one is scraped from the same{' '}
        <span className="mono">/metrics</span> endpoint Prometheus reads, so the dashboard and the
        alerting cannot disagree about whether a guarantee held.
      </div>
    </div>
  );
}

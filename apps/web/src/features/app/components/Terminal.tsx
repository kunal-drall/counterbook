"use client";

import { useId, useMemo, useState } from "react";
import { cloidToHex } from "@counterbook/sdk";
import { useMediaQuery } from "../lib/hooks";
import { useNetwork } from "../state/network";
import { buildFeeModel } from "../data/fee";
import { useEvents } from "../data/useEvents";
import { useAgentFills, useAgentOrders, useBook, useReference } from "../data/useHyperCore";
import { useSnapshot } from "../data/useSnapshot";
import { liveOrderStatus } from "../data/orders";
import { decodeVault } from "../data/vaultView";
import { ActivityPane } from "./ActivityPane";
import { ChartPane } from "./ChartPane";
import { CuratorPane } from "./CuratorPane";
import { FeePane } from "./FeePane";
import { Header } from "./Header";
import { InspectorPane } from "./InspectorPane";
import { InventoryPane } from "./InventoryPane";
import { LadderPane, type VaultOrderMark } from "./LadderPane";
import { MarketStrip } from "./MarketStrip";
import { OrdersPane } from "./OrdersPane";
import { TicketPane } from "./TicketPane";
import { Tabs, TabPanel, cx, type TabItem } from "./ui";

type MobileView = "market" | "book" | "vault" | "activity" | "curator" | "inspector";
type LowerTab = "orders" | "activity" | "curator" | "inspector";

const MOBILE_TABS: readonly TabItem<MobileView>[] = [
  { key: "market", label: "Market" },
  { key: "book", label: "Book" },
  { key: "vault", label: "Vault" },
  { key: "activity", label: "Activity" },
  { key: "curator", label: "Curator" },
  { key: "inspector", label: "Inspector" },
];

const LOWER_TABS: readonly TabItem<LowerTab>[] = [
  { key: "orders", label: "Book leg orders" },
  { key: "activity", label: "Activity" },
  { key: "curator", label: "Curator" },
  { key: "inspector", label: "Inspector" },
];

const LOWER_FOR_VIEW: Partial<Record<MobileView, LowerTab>> = {
  book: "orders",
  activity: "activity",
  curator: "curator",
  inspector: "inspector",
};

export function Terminal() {
  const { net, isTestnet } = useNetwork();
  const dep = net.deployment;
  const snap = useSnapshot();
  const reference = useReference(isTestnet);
  const book = useBook();
  const events = useEvents(snap.vault?.curator ?? null);
  const orders = useAgentOrders(dep?.coreAgent);
  const fills = useAgentFills(dep?.coreAgent);
  const isMobile = useMediaQuery("(max-width: 767.98px)", false);
  const [view, setView] = useState<MobileView>("market");
  // Before deployment the Inspector (live precompile bytes) is the useful default; after, the vault's orders.
  const [lowerPick, setLower] = useState<{ chainId: number; tab: LowerTab } | null>(null);
  const lower: LowerTab = lowerPick && lowerPick.chainId === net.chainId ? lowerPick.tab : dep ? "orders" : "inspector";
  const ids = useId();

  const vault = useMemo(
    () => (snap.vault ? decodeVault(snap.vault, net, snap.market?.mid ?? null) : null),
    [snap.vault, snap.market?.mid, net],
  );
  const fee = useMemo(() => buildFeeModel(snap.market, snap.vault, net), [snap.market, snap.vault, net]);

  const vaultOrders = useMemo<VaultOrderMark[]>(() => {
    const out: VaultOrderMark[] = (orders.data ?? [])
      .filter((o) => o.coin === net.mandate.coin)
      .map((o) => ({ side: o.side, px: Number(o.limitPx), sz: Number(o.sz), cloid: o.cloid ?? undefined, status: "resting" as const }));
    const live = snap.vault?.liveOrder;
    if (live) {
      const hex = cloidToHex(BigInt(live.cloid)).toLowerCase();
      if (!out.some((o) => o.cloid?.toLowerCase() === hex)) {
        out.push({
          side: live.isBuy ? "B" : "A",
          px: Number(live.limitPx) / 1e8,
          sz: Number(live.sz) / 1e8,
          cloid: hex,
          status: liveOrderStatus(hex, Number(live.placedBlock), snap.market?.blockNumber ?? null, fills.data),
        });
      }
    }
    return out;
  }, [orders.data, fills.data, snap.vault?.liveOrder, snap.market?.blockNumber, net.mandate.coin]);

  // Mobile visibility is CSS (max-md:hidden) keyed off `view`, which is the same on server and
  // client, so phones don't flash the desktop layout before hydration.
  const hideOnMobile = (v: MobileView) => (view === v ? "" : "max-md:hidden");
  const lowerOnMobile = view in LOWER_FOR_VIEW;
  const lowerTab: LowerTab = isMobile ? (LOWER_FOR_VIEW[view] ?? lower) : lower;
  const blockNumber = snap.market?.blockNumber ?? null;

  return (
    <div className="terminal-root flex min-h-dvh flex-col">
      <h1 className="sr-only">
        Counterbook terminal, {net.mandate.base.symbol}/{net.mandate.quote.symbol} mandate on {net.chain.name}
      </h1>
      <Header snap={snap} />
      <MarketStrip snap={snap} reference={reference} />

      <div className="sticky top-0 z-10 border-b border-slate bg-ink md:hidden">
        <Tabs items={MOBILE_TABS} value={view} onChange={setView} label="Terminal sections" idPrefix={`${ids}-m`} className="overflow-x-auto px-1" />
      </div>

      <main id="terminal" className="terminal" aria-label="Terminal">
        <div
          className={cx("ga-chart min-w-0", hideOnMobile("market"))}
          {...(isMobile ? { role: "tabpanel", id: `${ids}-m-panel-market`, "aria-labelledby": `${ids}-m-tab-market` } : {})}
        >
          <ChartPane
            market={snap.market}
            fee={fee}
            poolPrice={vault?.poolPrice ?? null}
            gapBp={vault?.gapBp ?? null}
            deployed={!!dep}
            className="h-full"
          />
        </div>
        <div className={cx("ga-fee min-w-0", hideOnMobile("market"))}>
          <FeePane model={fee} className="h-full" />
        </div>
        <div
          className={cx("ga-ladder min-w-0", hideOnMobile("book"))}
          {...(isMobile ? { role: "tabpanel", id: `${ids}-m-panel-book`, "aria-labelledby": `${ids}-m-tab-book` } : {})}
        >
          <LadderPane
            book={book.book}
            status={book.status}
            error={book.error}
            deployed={!!dep}
            vaultOrders={vaultOrders}
            poolPrice={vault?.poolPrice ?? null}
            className="h-full"
          />
        </div>
        <div
          className={cx("ga-ticket min-w-0", hideOnMobile("vault"))}
          {...(isMobile ? { role: "tabpanel", id: `${ids}-m-panel-vault`, "aria-labelledby": `${ids}-m-tab-vault` } : {})}
        >
          <TicketPane vault={vault} className="h-full" />
        </div>
        <div className={cx("ga-inventory min-w-0", hideOnMobile("vault"))}>
          <InventoryPane vault={vault} vaultError={snap.vaultError} blockNumber={blockNumber} className="h-full" />
        </div>
        <div
          className={cx("ga-lower min-w-0", !lowerOnMobile && "max-md:hidden")}
          {...(isMobile && view in LOWER_FOR_VIEW
            ? { role: "tabpanel", id: `${ids}-m-panel-${view}`, "aria-labelledby": `${ids}-m-tab-${view}` }
            : {})}
        >
          <LowerPanel
            tab={lowerTab}
            onTab={(t) => setLower({ chainId: net.chainId, tab: t })}
            idPrefix={`${ids}-lower`}
            content={{
              orders: (
                <OrdersPane
                  vault={snap.vault}
                  orders={orders.data}
                  fills={fills.data}
                  ordersError={orders.error ? (orders.error as Error).message : null}
                  events={events.events}
                  mid={snap.market?.mid ?? null}
                  blockNumber={blockNumber}
                />
              ),
              activity: <ActivityPane state={events} />,
              curator: <CuratorPane vault={snap.vault} blockNumber={blockNumber} />,
              inspector: <InspectorPane snap={snap} events={events.events} />,
            }}
          />
        </div>
      </main>
    </div>
  );
}

function LowerPanel({
  tab,
  onTab,
  idPrefix,
  content,
}: {
  tab: LowerTab;
  onTab: (t: LowerTab) => void;
  idPrefix: string;
  content: Record<LowerTab, React.ReactNode>;
}) {
  const title = LOWER_TABS.find((t) => t.key === tab)?.label ?? "";
  return (
    <section aria-label="Details" className="flex h-full min-h-0 min-w-0 flex-col rounded-[2px] bg-graphite">
      {/* Phones pick the section from the top tab bar, so this panel shows a title instead of tabs. */}
      <h2 className="type-title border-b border-slate px-3 py-2 md:hidden">{title}</h2>
      <Tabs items={LOWER_TABS} value={tab} onChange={onTab} label="Details" idPrefix={idPrefix} className="border-b border-slate px-1 max-md:hidden" />
      {LOWER_TABS.map((t) => (
        <TabPanel key={t.key} idPrefix={idPrefix} tab={t.key} active={tab === t.key} className="pane-scroll min-h-0 flex-1">
          {content[t.key]}
        </TabPanel>
      ))}
    </section>
  );
}

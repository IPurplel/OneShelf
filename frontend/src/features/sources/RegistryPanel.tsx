import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { api } from "@/api/client";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { Advanced } from "@/features/settings/Advanced";
import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import { isolate } from "@/lib/format";
import { Filters, matches, NO_FILTER } from "./Filters";
import { PackageReview } from "./PackageReview";
import { plainName } from "@/lib/sourceName";
import { kindWords } from "./source";

type Standing = "installed" | "available" | "update_available" | "pending_review" | "installed_newer" | "incompatible";
type Card = {
  id: string; name: string; version: string; trust_label: string; effective_trust: string; trust_basis?: string;
  state: Standing; installed_version: string | null; plugin_state: string | null; category?: string | null; languages?: string[];
};
type Listing = { configured: boolean; plugins: Card[] };
type Review = {
  id: string; name: string; version: string; publisher: string | null; description: string | null; capabilities: string[];
  permissions: string[]; added_permissions: string[]; tests_passed: boolean; test_cases: number; test_failures: string[];
  effective_trust: string; trust_basis?: string; claimed_trust: string; sha256: string; state: Standing;
  installed_version: string | null; plugin_state: string | null;
};

const GROUPS = ["update", "new", "have"] as const;
const groupOf = ({ state }: Card): typeof GROUPS[number] =>
  state === "available" ? "new" : state === "update_available" || state === "pending_review" ? "update" : "have";

/**
 * The trust a person can rely on, and never more: Official or Verified from the first-party list's own tiers, "signed"
 * only when a trusted key's signature was verified, and a plain "calls itself …" for what any other list merely claims.
 */
function trustKey(effective: string, claimed: string, basis?: string): StringKey {
  const signed = basis === "signature";
  if (effective === "official") return signed ? "trust.officialSigned" : "trust.official";
  if (effective === "verified_community") return signed ? "trust.verifiedSigned" : "trust.verified";
  if (effective === "invalid_signature") return "trust.invalid";
  return claimed === "official" ? "trust.claimsOfficial" : claimed === "verified_community" ? "trust.claimsVerified" : "trust.community";
}

/**
 * The published list, set against what is here: first what is newer, then what can be added. Every one goes through the
 * same review as a file, and is added only if its bytes are still those that were reviewed. Reading the list changes
 * nothing, and when it cannot be reached everything that is here goes on working.
 */
export function RegistryPanel() {
  const { t, number, language, errorText } = useI18n();
  const navigate = useNavigate();
  const [listing, setListing] = useState<Listing | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [filter, setFilter] = useState(NO_FILTER);
  const [chosen, setChosen] = useState<Card | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    try {
      setListing(await api.get<Listing>("/api/registry", refresh ? { refresh: true } : undefined));
      setUnreachable(false);
    } catch {
      setUnreachable(true);
    }
  }, []);
  useEffect(() => { void load(false); }, [load]);

  const asked = useRef<Card | null>(null);
  const close = () => { asked.current = null; setChosen(null); setReview(null); setProblem(null); };
  const look = async (card: Card) => {
    asked.current = card;
    setChosen(card);
    try {
      const found = await api.post<Review>("/api/registry/review-package", { plugin_id: card.id, version: card.version });
      if (asked.current === card) setReview(found);
    } catch (failure) {
      if (asked.current === card) setProblem(errorText(failure));
    }
  };
  const install = async (reviewed: Review) => {
    setProblem(null);
    setBusy(true);
    try {
      const { state } = await api.post<{ state: string }>("/api/registry/install", {
        plugin_id: reviewed.id, version: reviewed.version, approved_permissions: reviewed.permissions, sha256: reviewed.sha256,
      });
      const waits = state === "pending_review", updated = reviewed.installed_version !== null;
      toast.success(t(waits ? "package.waits" : updated ? "package.updated" : "package.added", { name: plainName(reviewed.name) }),
        { label: t("sources.show"), onSelect: () => navigate("/sources") });
      close();
      await load(false);
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
  };

  const again = <Button onClick={() => void load(true)}>{t("offline.retry")}</Button>;
  if (listing === null) return unreachable ? <Notice kind="problem" action={again}>{t("add.list.unreachable")}</Notice> : <Skeleton shape="rows" />;
  if (!listing.configured) return <Empty title={t("add.list.none")} action={<LinkButton to="/sources/add/file">{t("add.list.none.action")}</LinkButton>}>{t("add.list.none.why", { setting: isolate("ONESHELF_REGISTRY_URL"), file: isolate("docs/operations.md") })}</Empty>;

  const cards = listing.plugins.filter((card) => matches(card, filter)).sort((a, b) => plainName(a.name).localeCompare(plainName(b.name), language));
  const row = (card: Card): ReactNode => {
    const name = plainName(card.name), group = groupOf(card);
    const says = card.state === "update_available" ? t("add.list.fromTo", { from: isolate(card.installed_version ?? ""), to: isolate(card.version) })
      : card.state === "pending_review" ? t("add.list.waits", { version: isolate(card.version) })
      : card.state === "installed_newer" ? t("add.list.newer", { version: isolate(card.installed_version ?? "") })
      : card.state === "incompatible" ? t("add.list.incompatible") : null;
    const action = card.state === "update_available" ? "add.list.update" : card.state === "pending_review" ? "sources.review" : "package.add";
    return (
      <li key={card.id} className="sourcelist__row sourcelist__row--plain">
        <div className="sourcelist__words">
          <span className="sourcelist__name"><bdi>{name}</bdi></span>
          <span className="sourcelist__facts">
            <span>{kindWords(card, language)}</span>
            <span>{t(trustKey(card.effective_trust, card.trust_label, card.trust_basis))}</span>
            {card.plugin_state === "disabled" && <span>{t("sources.is.off")}</span>}
            {says && <span>{says}</span>}
          </span>
        </div>
        {group !== "have" && <Button aria-label={t("add.list.actionFor", { action: t(action), name })} onClick={() => void look(card)}>{t(action)}</Button>}
      </li>
    );
  };

  return (
    <>
      <p className="panel__help">{t("add.list.help")}</p>
      {unreachable && <Notice kind="problem" action={again}>{t("add.list.unreachable")}</Notice>}
      <Filters items={listing.plugins} filter={filter} onChange={setFilter} />
      {cards.length === 0 && <Empty title={t("sources.noMatch")} action={<Button onClick={() => setFilter(NO_FILTER)}>{t("sources.filter.clear")}</Button>} />}
      {GROUPS.map((group) => {
        const items = cards.filter((card) => groupOf(card) === group);
        if (items.length === 0) return null;
        const list = <ul className="sourcelist">{items.map(row)}</ul>;
        const title = t("sources.filter.counted", { label: t(`add.list.${group}`), count: number(items.length) });
        return group === "have" ? <Advanced key={group} label={title}>{list}</Advanced>
          : <section key={group} className="sourcegroup" aria-labelledby={`add-${group}`}><h2 id={`add-${group}`}>{title}</h2>{list}</section>;
      })}
      {chosen !== null && (
        <PackageReview name={plainName(chosen.name)} problem={problem} busy={busy} onClose={close} onInstall={() => { if (review) void install(review); }}
                       action={t(review?.state === "update_available" ? "add.list.update" : review?.state === "pending_review" ? "add.list.allow" : "package.add")}
                       found={review && {
                         ...review, from: review.installed_version, added: review.installed_version === null ? [] : review.added_permissions,
                         trust: t(trustKey(review.effective_trust, review.claimed_trust, review.trust_basis)),
                         passed: review.tests_passed, cases: review.test_cases, failures: review.test_failures,
                         note: review.plugin_state === "disabled" ? t("package.staysOff") : undefined,
                       }} />
      )}
    </>
  );
}

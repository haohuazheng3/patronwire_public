/**
 * Host classification for sponsor links: registrable domain (eTLD+1), creator infrastructure that is never a
 * sponsor (social, tip jars, link-in-bio, podcast hosts and trackers, newsletter hosts as the creator's own home),
 * affiliate-network fingerprints that map to a brand without a request, and generic shorteners that must be
 * resolved once (lib/intel/resolve.ts).
 *
 * Signals are read from the URL *before* it is cleaned: utm_*, ref, via, fpr, promo/code/coupon, network keys.
 * Then personal click ids are stripped (we store the link as published, minus ids that identify a reader).
 *
 * Pure module: no I/O. Lists are deliberately explicit — a missing entry only costs a resolution or a candidate in
 * the review queue; a wrong entry silently hides a real sponsor.
 */
import { parse } from "tldts";

/** eTLD+1, lower-case, private PSL suffixes honoured ("acme.vercel.app" stays "acme.vercel.app"). */
export function registrableDomain(hostOrUrl: string): string | null {
  const r = parse(hostOrUrl.toLowerCase(), { allowPrivateDomains: true });
  if (r.isIp || !r.domain || !r.publicSuffix) return null;
  return r.domain;
}

/** Same, but ICANN-only (used to recognise "brand.sjv.io" style network subdomains). */
export function icannDomain(hostOrUrl: string): string | null {
  const r = parse(hostOrUrl.toLowerCase());
  if (r.isIp || !r.domain) return null;
  return r.domain;
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Normalise a raw link: add a scheme to "www.x.com/y" / "x.com/y", drop fragments and trailing punctuation. */
export function normaliseUrl(raw: string): string | null {
  let s = raw.trim().replace(/[)\].,;:!?'"’”»]+$/u, "");
  if (!s) return null;
  if (/^\/\//.test(s)) s = `https:${s}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".")) return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ infrastructure (never a sponsor) */

/**
 * Registrable domains that host or support the creator rather than pay them. Matching is on eTLD+1 unless noted.
 * (Amazon, Apple and Google are handled host-by-host below: Audible or Amazon retail can be a real sponsor.)
 */
const INFRA_DOMAINS = new Set<string>([
  // social & messaging
  "twitter.com", "x.com", "t.co", "instagram.com", "facebook.com", "fb.com", "fb.me", "fb.watch", "tiktok.com",
  "threads.net", "threads.com", "linkedin.com", "lnkd.in", "reddit.com", "redd.it", "discord.gg", "discord.com",
  "discordapp.com", "t.me", "telegram.me", "telegram.org", "snapchat.com", "pinterest.com", "pin.it", "twitch.tv",
  "bsky.app", "mastodon.social", "whatsapp.com", "wa.me", "tumblr.com", "medium.com", "quora.com", "vk.com",
  "weibo.com", "line.me", "kick.com", "rumble.com", "odysee.com", "truthsocial.com", "clubhouse.com",
  // video / audio platforms and podcast directories
  "youtube.com", "youtu.be", "youtube-nocookie.com", "vimeo.com", "spotify.com", "spoti.fi", "spotifycdn.com",
  "soundcloud.com", "pocketcasts.com", "pca.st", "overcast.fm", "castbox.fm", "castro.fm", "podcastaddict.com",
  "podchaser.com", "player.fm", "listennotes.com", "iheart.com", "iheartradio.com", "tunein.com", "stitcher.com",
  "deezer.com", "pandora.com", "podbay.fm", "goodpods.com", "podcastindex.org", "fountain.fm",
  "podverse.fm", "pod.link", "podlink.to", "plinkhq.com", "radiopublic.com", "music.youtube.com", "truefans.fm",
  // podcast hosting, ad-insertion and measurement
  "megaphone.fm", "libsyn.com", "libsynpro.com", "buzzsprout.com", "simplecast.com", "simplecastaudio.com",
  "acast.com", "acastcdn.com", "omny.fm", "omnycontent.com", "omnystudio.com", "podtrac.com", "chartable.com",
  "chtbl.com", "chrt.fm", "art19.com", "anchor.fm", "podbean.com", "spreaker.com", "captivate.fm", "transistor.fm",
  "redcircle.com", "pinecast.com", "fireside.fm", "audioboom.com", "pdst.fm", "podsights.com", "pscrb.fm",
  "podscribe.com", "podscribe.ai", "arttrk.com", "claritaspod.com", "op3.dev", "mgln.ai", "magellan.ai",
  "podcastchoices.com", "adswizz.com", "veritonic.com", "swap.fm", "blubrry.com", "blubrry.net", "podnews.net",
  "headliner.app", "flightcast.com", "zencast.fm", "podigee.io", "ausha.co", "hubhopper.com",
  "podomatic.com", "whooshkaa.com", "megaphone.link", "podtrac.net", "wondery.fm", "barstool.link",
  "sounder.fm", "rss.com", "podhome.fm", "letscast.fm", "castos.com", "audiomeans.fr", "springcast.fm",
  // tip jars, memberships, creator storefronts
  "patreon.com", "ko-fi.com", "buymeacoffee.com", "buymeacoff.ee", "memberful.com", "supercast.com", "glow.fm",
  "gum.co", "locals.com", "subscribestar.com", "onlyfans.com", "fansly.com", "fanfix.io",
  "throne.com", "streamlabs.com", "streamelements.com", "tipeeestream.com", "cash.app", "venmo.com", "paypal.me",
  "paypal.com", "givebutter.com", "gofundme.com", "kickstarter.com", "indiegogo.com", "stan.store", "passes.com",
  "uscreen.tv", "mykajabi.com", "mighty.network", "mightynetworks.com", "geneva.com", "fanhouse.app", "cameo.com", "intro.co",
  "calendly.com", "cal.com", "tidycal.com", "zcal.co", "savvycal.com",
  // link-in-bio
  "linktr.ee", "linktree.com", "beacons.ai", "beacons.page", "linkin.bio", "bio.link", "campsite.bio", "hoo.be",
  "snipfeed.co", "carrd.co", "lnk.bio", "solo.to", "taplink.cc", "allmylinks.com", "msha.ke", "milkshake.app",
  "komi.io", "flow.page", "linkpop.com", "tap.bio", "withkoji.com", "koji.to", "znap.link", "linkbio.co",
  // merch & print-on-demand stores (creator-owned shops)
  "teespring.com", "spring.com", "creator-spring.com", "spreadshop.com", "spreadshirt.com", "represent.com",
  "fourthwall.com", "merchbar.com", "redbubble.com", "teepublic.com", "bonfire.com", "printful.com", "shopify.link",
  "threadless.com", "merchtable.com", "bandcamp.com", "zazzle.com", "society6.com", "storenvy.com",
  // newsletter hosting as the creator's own home (subdomains are publications), email click-trackers
  "substack.com", "substackcdn.com", "substack-post-media.com", "buttondown.email", "buttondown.com",
  "ghost.io", "mailchi.mp", "list-manage.com", "createsend.com", "cmail19.com", "cmail20.com", "ck.page",
  "convertkit-mail.com", "convertkit-mail2.com", "convertkit-mail3.com", "convertkit-mail4.com", "kit.co",
  "sendgrid.net", "mlsend.com", "mailerlite.com", "mailerlite.io", "sendibt3.com", "sendinblue.com", "brevo.com",
  "klclick.com", "klclick1.com", "klclick2.com", "klclick3.com", "aweber.com", "emailoctopus.com", "eocampaign1.com",
  "flodesk.com", "revue.email", "getrevue.co", "tinyletter.com", "substack.email", "beehiiv.net", "mail.beehiiv.com",
  "hubspotlinks.com", "hs-sites.com", "hubspotemail.net", "mandrillapp.com", "mailgun.org", "postmarkapp.com",
  "rs6.net", "constantcontact.com", "campaign-archive.com", "us1.list-manage.com", "e.customeriomail.com",
  "customeriomail.com", "lt.emlnk1.com", "click.pstmrk.it", "pstmrk.it", "awstrack.me", "r20.rs6.net",
  // generic references that are never the paying party
  "google.com", "goo.gl", "g.co", "g.page", "forms.gle", "gstatic.com", "googleusercontent.com", "blogger.com",
  "blogspot.com", "wikipedia.org", "wikimedia.org", "wikidata.org", "archive.org", "w3.org", "schema.org",
  "gravatar.com", "wp.com", "wordpress.com", "wordpress.org", "feedburner.com", "feedblitz.com", "feedly.com",
  "creativecommons.org", "doi.org", "arxiv.org", "ncbi.nlm.nih.gov", "nih.gov", "pubmed.gov", "scholar.google.com",
  "imgur.com", "giphy.com", "unsplash.com", "pexels.com", "flickr.com", "cloudfront.net", "amazonaws.com",
  "akamaihd.net", "cloudflare.com", "jsdelivr.net", "typekit.net", "fonts.googleapis.com", "bit.ai",
  "ad-choices.com", "aboutads.info", "networkadvertising.org", "optout.aboutads.info", "privacyrights.org",
  "eventbrite.com", "meetup.com", "zoom.us", "lu.ma", "luma.com", "tally.so", "jotform.com",
  "docs.google.com", "drive.google.com", "dropbox.com", "notion.site", "super.site",
  "gitbook.io", "readthedocs.io", "readme.io", "github.io", "gitlab.io", "pages.dev", "netlify.app", "vercel.app",
  "herokuapp.com", "glitch.me", "replit.app", "framer.website", "webflow.io", "wixsite.com", "squarespace-cdn.com",
  "myshopify.com", "shopifycdn.com", "bigcartel.com", "etsy.com", "ebay.com", "craigslist.org",
  // sponsorship marketplaces and ad-sales tools: "sponsor this newsletter" links, never the paying brand
  "passionfroot.me", "advertisecast.com", "sparkloop.app", "gumball.fm", "podcorn.com", "paved.com",
]);

/** Exact hosts that are infrastructure even though their registrable domain may be a real sponsor. */
const INFRA_HOSTS = new Set<string>([
  "podcasts.apple.com", "itunes.apple.com", "music.apple.com", "apps.apple.com", "tv.apple.com", "books.apple.com",
  "geo.itunes.apple.com", "embed.podcasts.apple.com", "play.google.com", "podcasts.google.com", "music.amazon.com",
  "music.amazon.co.uk", "music.amazon.ca", "amazon.com/music", "open.spotify.com", "podcasters.spotify.com",
  "creators.spotify.com", "anchor.fm", "news.google.com", "maps.google.com", "goo.gl", "apple.co",
  "music.youtube.com", "m.youtube.com", "studio.youtube.com", "audible.com/podcasts", "feeds.feedburner.com",
  "smile.amazon.com", "aws.amazon.com/podcasts",
]);

/**
 * Paths that are documents, forms or profiles hosted by a brand's product rather than the brand itself
 * (a public Notion page, a Typeform survey, a Canva design, a GitHub Sponsors page).
 */
const PATH_INFRA: RegExp[] = [
  /^(?:notion\.so|notion\.com)\/(?:[^?#]*-)?[0-9a-f]{32}/,
  /^typeform\.com\/to\//,
  /^canva\.com\/design\//,
  /^figma\.com\/(?:file|design|proto|board|community\/file)\//,
  /^loom\.com\/(?:share|embed)\//,
  /^github\.com\/sponsors\//,
  /^airtable\.com\/(?:shr|app|embed)/,
  /^dropbox\.com\/(?:s|scl|sh)\//,
  /^apple\.com\/[a-z-]*\/?(?:newsroom|podcasts?)\//,
  /^amazon\.com\/(?:shop|stores|hz\/wishlist)\//,
  /^shopify\.com\/(?:s|tools)\//,
  /^framer\.(?:com|website)\/projects\//,
  /^webflow\.com\/made-in-webflow\//,
];

/** Hosts whose subdomains are the creator's own publication (but whose root may sponsor: beehiiv, Kit, Ghost). */
const PUBLICATION_ROOTS = new Set<string>([
  "beehiiv.com", "kit.com", "ghost.io", "substack.com", "medium.com", "buttondown.email", "kajabi.com", "teachable.com",
  "thinkific.com", "podia.com", "gumroad.com", "circle.so", "systeme.io", "stan.store", "hashnode.dev", "dev.to",
]);
/** Hosts where the first path segment is a creator's community or store (skool.com/<group>, gumroad.com/<user>). */
const PATH_COMMUNITY_ROOTS = new Set<string>(["skool.com", "gumroad.com", "ko-fi.com", "teachable.com", "whop.com", "dev.to", "hashnode.com"]);

/* ------------------------------------------------------------------ shorteners & affiliate networks */

/** Generic shorteners: the brand is only known after one resolution. */
const SHORTENERS = new Set<string>([
  "bit.ly", "bitly.com", "bitly.ws", "j.mp", "tinyurl.com", "geni.us", "lnk.to", "rebrand.ly", "ow.ly", "buff.ly",
  "shorturl.at", "cutt.ly", "is.gd", "v.gd", "tiny.cc", "rb.gy", "bl.ink", "dub.sh", "dub.link", "trib.al", "smarturl.it", "found.ee", "short.io", "shor.by", "t.ly", "tr.im", "x.co", "qr.net", "lnkiy.com",
  "snip.ly", "clck.ru", "s.id", "urlz.fr", "vo.la", "zpr.io", "pxlme.me", "go.skimresources.com", "skimresources.com",
  "redirect.viglink.com", "viglink.com", "shop-links.co", "howl.link", "go.shopmy.us", "shopmy.us", "liketk.it",
  "shopltk.com", "liketoknow.it", "tidd.ly", "prf.hn", "fave.co", "go2l.ink", "linksredirect.com", "urlgeni.us",
  "amzlink.to", "a.co", "trk.as", "glnk.io", "linkly.link", "rebrandly.com", "lnkd.to", "ln.run", "spr.ly",
  "hubs.ly", "hubs.la", "hubspot.link", "sprout.link", "seeme.me", "lmg.gg", "pxf.io", "go.link", "app.link", "page.link", "onelink.me",
  "sjv.io", "7eer.net", "ojrq.net", "evyy.net", "vzew.net", "kqzyfj.com", "anrdoezrs.net", "tkqlhce.com",
  "jdoqocy.com", "dpbolvw.net", "emjcd.com", "qksrv.net", "ftjcfx.com", "lduhtrp.net", "tqlkg.com", "awltovhc.com",
  "yceml.net", "apmebf.com", "afcyhf.com", "click.linksynergy.com", "linksynergy.com", "awin1.com", "zenaps.com",
  "shareasale.com", "shareasale-analytics.com", "partnerize.com", "pjtra.com", "pntra.com", "pntrs.com", "pjatr.com",
  "gopjn.com", "pntrac.com", "avantlink.com", "flexlinkspro.com", "refersion.com", "goaffpro.com", "tapfiliate.com",
  "rstyle.me", "shopstyle.it", "go.magik.ly", "magik.ly", "linkby.com", "levanta.io", "bam-x.com", "narrativ.com",
  "lmno.link", "mavely.app.link", "mavelyinfluencer.com", "joinmavely.com", "trk.mail.ru", "go.redirectingat.com",
  "redirectingat.com", "anrdoezrs.com", "commission-junction.com", "dotomi.com", "app.adjust.com", "adj.st",
  "c.gle", "lnk.co", "podcastlinks.co", "podfollow.com", "linkfire.com", "ffm.to", "song.link", "album.link",
]);

export type Network =
  | "amazon"
  | "awin"
  | "impact"
  | "cj"
  | "rakuten"
  | "shareasale"
  | "partnerstack"
  | "firstpromoter"
  | "dub"
  | "rewardful"
  | "lemonsqueezy"
  | "appsflyer"
  | "branch"
  | "skimlinks"
  | "sovrn"
  | "partnerize"
  | "pepperjam"
  | "shopmy"
  | "ltk";

const IMPACT_DOMAINS = new Set(["sjv.io", "pxf.io", "7eer.net", "ojrq.net", "evyy.net", "vzew.net", "r4ve.net", "a3t8.net", "uqhv.net", "xucqmb.net", "dpbolvw.com", "ixby.net", "mvwx.net"]);
/** Affiliate networks (the network itself, not a brand): PartnerStack links and Impact's own hosts. */
const NETWORK_DOMAINS = new Set(["partnerstack.com", "partnerlinks.io", "impact.com", "impactradius.com", "impactradius-event.com"]);

/**
 * Hosts we never request, whatever the caller (internal notes "source compliance"): PartnerStack (code of conduct 4(b))
 * and its link domain, Impact and every Impact tracking domain (identified by link fingerprint only), LinkedIn,
 * YouTube (official API only, never pages), SponsorBlock, TikHub. Substack hosts are allowed only for RSS feeds.
 * Matched on the host and every parent domain.
 */
const NEVER_FETCH: Record<string, string> = {
  "partnerstack.com": "partnerstack",
  "partnerlinks.io": "partnerstack",
  "impact.com": "impact",
  "impactradius.com": "impact",
  "impactradius-event.com": "impact",
  ...Object.fromEntries([...IMPACT_DOMAINS].map((d) => [d, "impact"])),
  "linkedin.com": "linkedin",
  "lnkd.in": "linkedin",
  "youtube.com": "youtube",
  "youtu.be": "youtube",
  "youtube-nocookie.com": "youtube",
  "ytimg.com": "youtube",
  "ajay.app": "sponsorblock",
  "tikhub.io": "tikhub",
};
/** Substack: only feed URLs (/feed, …/feed/podcast/<id>.rss); pages are off limits under its terms. */
const SUBSTACK_FEED_PATH = /^\/feed(?:\/|$)|\.(?:rss|xml)$/i;

/**
 * Infrastructure that only forwards: platform shorteners, email click-trackers, and Shopify's store hosts (which
 * redirect to the shop's own domain). Reached through a redirect it is followed like a shortener, not taken as the
 * landing page (other infrastructure — profiles, link-in-bio pages, platforms — is never asked).
 */
const FORWARDING_INFRA = new Set<string>([
  "t.co", "goo.gl", "g.co", "fb.me", "pin.it", "spoti.fi", "apple.co", "shopify.link", "myshopify.com",
  "list-manage.com", "createsend.com", "cmail19.com", "cmail20.com", "convertkit-mail.com", "convertkit-mail2.com",
  "convertkit-mail3.com", "convertkit-mail4.com", "sendgrid.net", "mlsend.com", "sendibt3.com", "klclick.com",
  "klclick1.com", "klclick2.com", "klclick3.com", "eocampaign1.com", "hubspotlinks.com", "mandrillapp.com",
  "mailgun.org", "rs6.net", "customeriomail.com", "emlnk1.com", "pstmrk.it", "awstrack.me",
]);

/** Whether a URL's host (or a parent domain of it) only forwards to another URL. */
export function isForwardingInfra(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  const labels = host.split(".");
  for (let i = 0; i < labels.length - 1; i++) if (FORWARDING_INFRA.has(labels.slice(i).join("."))) return true;
  return false;
}

/** Why a URL must never be requested (null = it may be, subject to robots.txt). */
export function neverFetchReason(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "unparseable";
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const reason = NEVER_FETCH[labels.slice(i).join(".")];
    if (reason) return reason;
  }
  if ((host === "substack.com" || host.endsWith(".substack.com")) && !SUBSTACK_FEED_PATH.test(u.pathname)) return "substack-page";
  return null;
}
const CJ_DOMAINS = new Set(["anrdoezrs.net", "tkqlhce.com", "jdoqocy.com", "dpbolvw.net", "kqzyfj.com", "emjcd.com", "qksrv.net", "ftjcfx.com", "lduhtrp.net", "tqlkg.com", "awltovhc.com", "yceml.net", "apmebf.com", "afcyhf.com", "anrdoezrs.com"]);
const PEPPERJAM_DOMAINS = new Set(["pjtra.com", "pntra.com", "pntrs.com", "pjatr.com", "gopjn.com", "pntrac.com"]);
const AMAZON_RETAIL = /^(?:www\.|smile\.)?amazon\.(?:com|co\.uk|ca|de|fr|it|es|co\.jp|com\.au|in|com\.mx|com\.br|nl|se|sg|ae|sa|pl|com\.tr|com\.be)$/;
/** Generic subdomain labels that never name a brand ("go.x.sjv.io", "imp.i123.net"). */
const GENERIC_SUBDOMAIN = /^(?:www|go|get|try|link|links|click|track|trk|tracking|imp|ad|ads|aff|affiliate|partners?|refer|ref|r|l|t|c|s|m|app|shop|store|join|offer|promo|deals?|i\d+|[a-z]?\d+)$/;

/** URL parameters recorded as signals before cleaning. */
const SIGNAL_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref", "via", "fpr", "promo", "code", "coupon", "discount", "aff", "affiliate", "tag", "gspk", "ps_partner_key", "awinmid", "pid", "c", "irclickid", "offer"];

/** Click ids and subscriber ids that identify a reader: always stripped from stored links. */
const PERSONAL_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "twclid", "ttclid", "li_fat_id", "igshid", "si",
  "mc_eid", "mc_cid", "_hsenc", "_hsmi", "__hssc", "__hstc", "__hsfp", "hsctatracking", "mkt_tok", "oly_enc_id",
  "oly_anon_id", "vero_id", "vero_conv", "rb_clickid", "ck_subscriber_id", "subscriber_id", "sub_id", "subid",
  "email", "e", "user_id", "uid", "irclickid", "clickid", "click_id", "_branch_match_id", "_kx", "ml_subscriber",
  "ml_subscriber_hash", "s_cid", "spm", "yclid", "_openstat", "sc_cid", "trk_contact", "trk_msg", "trk_sid",
  "trk_link", "ref_src", "ref_url", "sfcid", "shad", "ued_sig", "awc", "sscid", "cjevent", "cjdata", "ranmid",
  "raneaid", "ransiteid", "ranlinkid", "xcust", "_gl", "_ga",
]);

export type HostClass =
  | { type: "infra"; reason: string }
  | { type: "own" }
  | { type: "shortener" }
  | { type: "affiliate"; network: Network; merchantKey?: string; destination?: string; nameHint?: string; resolve: boolean }
  | { type: "brand"; domain: string };

export interface LinkSignals {
  /** utm_medium looks like a paid placement (paid-email, sponsorship, influencer…). */
  paidUtm: boolean;
  /** utm_source / medium mention podcast / newsletter / creator programmes (weaker). */
  sponsorUtm: boolean;
  /** utm_medium = affiliate / partner network (affiliate, not a paid read). */
  affiliateUtm: boolean;
  /** promo / code / coupon value carried in the URL. */
  promoCode: string | null;
  /** ref / via / fpr value (vanity or affiliate id). */
  refValue: string | null;
  /** Raw signal parameters seen (name=value, lower-case names). */
  params: Record<string, string>;
}

/** Read signals from the URL (call on the raw URL, before cleanUrl). */
export function linkSignals(url: string): LinkSignals {
  const out: LinkSignals = { paidUtm: false, sponsorUtm: false, affiliateUtm: false, promoCode: null, refValue: null, params: {} };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return out;
  }
  for (const [k0, v0] of u.searchParams) {
    const k = k0.toLowerCase();
    if (!SIGNAL_PARAMS.includes(k)) continue;
    const v = v0.trim().slice(0, 80);
    out.params[k] = v;
  }
  const medium = (out.params.utm_medium ?? "").toLowerCase();
  const source = (out.params.utm_source ?? "").toLowerCase();
  if (/^paid/.test(medium) || /^(?:sponsor(?:ed|ship|ships|s)?|influencers?|creators?|influencer[-_]?marketing|creator[-_]?partnerships?|podcast[-_]?(?:ad|ads|sponsor(?:ship)?s?|read)|newsletter[-_]?(?:ad|ads|sponsor(?:ship)?s?)|native[-_]?(?:ad|newsletter)|dedicated[-_]?(?:email|send))$/.test(medium)) {
    out.paidUtm = true;
  } else if (/^(?:podcasts?|newsletters?|youtube[-_]?(?:creator|influencer)s?|creator[-_]?program|ambassadors?)$/.test(medium) || /^(?:podcasts?|newsletter|influencer|creator|sponsor)/.test(source)) {
    out.sponsorUtm = true;
  }
  if (/^(?:affiliates?|aff|partners?|partnerstack|impact|cj|awin|referral[-_]?program)$/.test(medium)) out.affiliateUtm = true;
  const code = out.params.promo ?? out.params.code ?? out.params.coupon ?? out.params.discount ?? null;
  if (code && /^[A-Za-z0-9][A-Za-z0-9_-]{1,24}$/.test(code)) out.promoCode = code.toUpperCase();
  out.refValue = out.params.ref ?? out.params.via ?? out.params.fpr ?? null;
  return out;
}

/** Strip reader-identifying parameters (keep utm_*, ref, via, promo codes: they are the public sponsor link). */
export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (PERSONAL_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
    }
    u.hash = "";
    let s = u.toString();
    if (s.endsWith("?")) s = s.slice(0, -1);
    return s.slice(0, 1000);
  } catch {
    return url.slice(0, 1000);
  }
}

function decodeParamUrl(v: string | null): string | undefined {
  if (!v) return undefined;
  let s = v;
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(s); i++) {
    try {
      s = decodeURIComponent(s);
    } catch {
      break;
    }
  }
  return normaliseUrl(s) ?? undefined;
}

function subLabel(host: string, base: string): string | undefined {
  const sub = host.endsWith(`.${base}`) ? host.slice(0, -(base.length + 1)) : "";
  const first = sub.split(".").filter(Boolean).pop();
  return first && !GENERIC_SUBDOMAIN.test(first) && first.length >= 3 ? first : undefined;
}

/**
 * Classify one link. `ownDomains` are the creator's own registrable domains (their site, their shortener).
 * Order: own → infra → known affiliate fingerprints (mapped without a request) → shorteners → brand domain.
 */
export function classifyUrl(url: string, ownDomains: Iterable<string> = []): HostClass {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { type: "infra", reason: "unparseable" };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const domain = registrableDomain(host);
  const icann = icannDomain(host);
  if (!domain) return { type: "infra", reason: "no-domain" };
  const own = new Set([...ownDomains].map((d) => d.toLowerCase()));
  if (own.has(domain) || (icann && own.has(icann))) return { type: "own" };
  const path = u.pathname.toLowerCase();
  if (INFRA_HOSTS.has(host) || INFRA_HOSTS.has(`${host}${path.split("/").slice(0, 2).join("/")}`)) return { type: "infra", reason: host };

  const hostPath = `${host}${path}`;
  if (PATH_INFRA.some((re) => re.test(hostPath))) return { type: "infra", reason: "hosted-document" };
  if (domain === "typeform.com" && host !== "typeform.com") return { type: "infra", reason: "typeform-form" };

  const q = u.searchParams;
  // Amazon retail + Associates
  if (AMAZON_RETAIL.test(u.hostname.toLowerCase())) {
    if (path.startsWith("/shop/") || path.startsWith("/stores/") || path.startsWith("/music") || path.startsWith("/hz/wishlist") || path.startsWith("/registry")) {
      return { type: "infra", reason: "amazon-storefront" };
    }
    if (q.get("tag")) return { type: "affiliate", network: "amazon", merchantKey: "amazon", resolve: false };
    return { type: "brand", domain: "amazon.com" };
  }
  if (host === "amzn.to" || host === "amzn.com" || host === "a.co") return { type: "affiliate", network: "amazon", merchantKey: "amazon", resolve: false };

  // Awin: awin1.com/cread.php?awinmid=MID&awinaffid=…&ued=DEST
  if (domain === "awin1.com" || domain === "zenaps.com") {
    const mid = q.get("awinmid") ?? q.get("mid") ?? undefined;
    return { type: "affiliate", network: "awin", merchantKey: mid ? `awin:${mid}` : undefined, destination: decodeParamUrl(q.get("ued") ?? q.get("p")), resolve: !q.get("ued") && !q.get("p") && !mid };
  }
  // Impact: <brand>.sjv.io/c/<account>/<ad>/<campaign>. Identified by fingerprint only: never requested, so the
  // brand comes from the campaign id, the subdomain or an explicit ?u= destination.
  if (icann && IMPACT_DOMAINS.has(icann)) {
    const m = path.match(/^\/c\/(\d+)\/\d+\/(\d+)/);
    return { type: "affiliate", network: "impact", merchantKey: m ? `impact:${m[2]}` : undefined, destination: decodeParamUrl(q.get("u")), nameHint: subLabel(host, icann), resolve: false };
  }
  // PartnerStack links (<brand>.partnerlinks.io/<code>) and the networks' own hosts: never requested, never a brand.
  if (icann && NETWORK_DOMAINS.has(icann)) {
    const network: Network = icann.startsWith("impact") ? "impact" : "partnerstack";
    const sub = icann === "partnerlinks.io" ? subLabel(host, icann) : undefined;
    return { type: "affiliate", network, merchantKey: sub ? `partnerstack:${sub}` : undefined, nameHint: sub, resolve: false };
  }
  // CJ
  if (icann && CJ_DOMAINS.has(icann)) {
    return { type: "affiliate", network: "cj", destination: decodeParamUrl(q.get("url")), resolve: !q.get("url") };
  }
  // Rakuten LinkShare
  if (domain === "linksynergy.com") return { type: "affiliate", network: "rakuten", merchantKey: q.get("mid") ? `rakuten:${q.get("mid")}` : undefined, destination: decodeParamUrl(q.get("murl")), resolve: !q.get("murl") };
  if (domain === "shareasale.com") return { type: "affiliate", network: "shareasale", merchantKey: q.get("m") ? `shareasale:${q.get("m")}` : undefined, destination: decodeParamUrl(q.get("urllink")), resolve: !q.get("urllink") };
  if (domain === "skimresources.com") return { type: "affiliate", network: "skimlinks", destination: decodeParamUrl(q.get("url")), resolve: !q.get("url") };
  if (domain === "viglink.com") return { type: "affiliate", network: "sovrn", destination: decodeParamUrl(q.get("u")), resolve: !q.get("u") };
  if (domain === "prf.hn" || domain === "partnerize.com") return { type: "affiliate", network: "partnerize", destination: decodeParamUrl((path.match(/\/destination:([^/]+)/) ?? [])[1] ?? null), resolve: true };
  if (icann && PEPPERJAM_DOMAINS.has(icann)) return { type: "affiliate", network: "pepperjam", destination: decodeParamUrl(q.get("url")), resolve: !q.get("url") };
  if (domain === "shopmy.us") return { type: "affiliate", network: "shopmy", resolve: true };
  if (domain === "liketk.it" || domain === "shopltk.com" || domain === "liketoknow.it") return { type: "affiliate", network: "ltk", resolve: true };
  // AppsFlyer OneLink / Branch: <brand>.onelink.me, <brand>.app.link — the subdomain names the app; the target is
  // an app store, so never resolve.
  if (domain === "onelink.me" || icann === "onelink.me") return { type: "affiliate", network: "appsflyer", merchantKey: `onelink:${host.split(".")[0]}`, nameHint: subLabel(host, "onelink.me"), resolve: false };
  if (icann === "app.link" || domain === "app.link" || host.endsWith(".app.link")) return { type: "affiliate", network: "branch", merchantKey: `branch:${host.split(".")[0]}`, nameHint: subLabel(host, "app.link"), resolve: false };

  if (SHORTENERS.has(host) || SHORTENERS.has(domain) || (icann && SHORTENERS.has(icann))) return { type: "shortener" };

  // Newsletter / blog hosts: the subdomain is a publication (the creator's own home or another creator).
  if (PUBLICATION_ROOTS.has(domain) && host !== domain) return { type: "infra", reason: "publication-subdomain" };
  if (PATH_COMMUNITY_ROOTS.has(domain) && host === domain && /^\/(?!signup|pricing|about|features|affiliates?|partners?|creators?|ref\b)[^/?#]{2,}/.test(path)) {
    return { type: "infra", reason: "community-path" };
  }
  if (INFRA_DOMAINS.has(domain) || INFRA_DOMAINS.has(host) || (icann && INFRA_DOMAINS.has(icann))) return { type: "infra", reason: domain };

  // Affiliate parameters on the brand's own domain: brand is the domain itself.
  if (q.get("gspk") || q.get("ps_partner_key")) return { type: "affiliate", network: "partnerstack", merchantKey: `partnerstack:${domain}`, destination: url, resolve: false };
  if (q.get("fpr") || q.get("fp_ref")) return { type: "affiliate", network: "firstpromoter", merchantKey: `firstpromoter:${domain}`, destination: url, resolve: false };
  if (q.get("aff") && /lemonsqueezy|\.lemonsqueezy\.com$/.test(host)) return { type: "affiliate", network: "lemonsqueezy", destination: url, resolve: false };
  return { type: "brand", domain };
}

/** The brand domain a link points at without any request, or null when it needs resolution / is not a brand. */
export function staticBrandDomain(cls: HostClass): string | null {
  if (cls.type === "brand") return cls.domain;
  if (cls.type === "affiliate") {
    if (cls.network === "amazon") return "amazon.com";
    if (cls.destination) {
      const d = registrableDomain(new URL(cls.destination).hostname);
      if (d && classifyUrl(cls.destination).type === "brand") return d;
    }
  }
  return null;
}

/**
 * True when the domain is creator infrastructure, an affiliate network or a host we never request (used to drop
 * domain candidates before anything fetches the domain's home page).
 */
export function isInfraDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  return INFRA_DOMAINS.has(d) || SHORTENERS.has(d) || NETWORK_DOMAINS.has(d) || IMPACT_DOMAINS.has(d) || neverFetchReason(`https://${d}/`) !== null;
}

/** A display name from a domain when nothing better is known ("wisprflow.ai" → "Wisprflow"). */
export function nameFromDomain(domain: string): string {
  const r = parse(domain, { allowPrivateDomains: true });
  const base = (r.domainWithoutSuffix ?? domain.split(".")[0] ?? domain).replace(/^(?:get|try|join|use|drink|eat|shop|go)(?=[a-z]{4,})/, "");
  return base
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

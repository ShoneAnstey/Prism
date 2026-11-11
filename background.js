// Background Service Worker for Prism Reader

// Detected feeds are stored per tab in chrome.storage.session so they
// survive service-worker suspension (MV3 kills the worker after ~30s
// idle; an in-memory object would be empty by the time the popup asks).
const feedKey = (tabId) => `tabFeeds:${tabId}`;

// Single message listener. Return true only for handlers that respond
// asynchronously; returning true without ever calling sendResponse
// leaves the sender's promise hanging.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === "feedsDetected" && sender.tab) {
        const tabId = sender.tab.id;
        chrome.storage.session.set({ [feedKey(tabId)]: { feeds: message.feeds } });

        // Set badge with feed count
        const count = message.feeds.length;
        chrome.action.setBadgeText({ tabId: tabId, text: count.toString() });
        chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: "#a855f7" });
        chrome.action.setTitle({ tabId: tabId, title: `Prism Reader — ${count} feed${count > 1 ? 's' : ''} found!` });
        return false;
    }

    if (message.action === "getDetectedFeedsForTab") {
        const key = feedKey(message.tabId);
        chrome.storage.session.get(key).then((data) => {
            sendResponse(data[key] || null);
        });
        return true; // async
    }

    if (message.action === "clearBadge") {
        chrome.action.setBadgeText({ text: "" });
        chrome.action.setTitle({ title: "Prism Reader" });
        sendResponse({ ok: true });
        return false;
    }

    return false;
});

// Clean up when tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
    chrome.storage.session.remove(feedKey(tabId));
});

// Clean up badge when navigating away
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) {
        chrome.storage.session.remove(feedKey(tabId));
        chrome.action.setBadgeText({ tabId: tabId, text: "" });
    }
});

// -------- PERIODIC FEED CHECKER (UNREAD BADGE) --------

// Set up alarms for periodic tasks
chrome.runtime.onInstalled.addListener(() => {
    chrome.alarms.create("checkFeeds", { periodInMinutes: 30 });
    chrome.alarms.create("syncOPML", { periodInMinutes: 60 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === "checkFeeds") {
        await checkForNewArticles();
    } else if (alarm.name === "syncOPML") {
        await autoBackupOPML();
    }
});

// -------- OPML AUTO-BACKUP --------
async function autoBackupOPML() {
    try {
        const data = await chrome.storage.local.get("subscriptions");
        const subs = data.subscriptions || [];
        if (subs.length === 0) return;

        let opml = `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>Prism Reader Subscriptions</title>\n    <dateCreated>${new Date().toUTCString()}</dateCreated>\n  </head>\n  <body>\n`;
        for (const sub of subs) {
            const title = (sub.title || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
            const url = (sub.url || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
            const site = (sub.siteUrl || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
            opml += `    <outline type="rss" text="${title}" title="${title}" xmlUrl="${url}" htmlUrl="${site}" />\n`;
        }
        opml += `  </body>\n</opml>`;

        await chrome.storage.local.set({
            opmlBackup: opml,
            opmlBackupDate: Date.now()
        });
        console.log("OPML auto-backup complete:", subs.length, "feeds");
    } catch (e) {
        console.error("OPML auto-backup error:", e);
    }
}

// -------- NEW ARTICLE CHECKER --------

// DOMParser is NOT available in MV3 service workers, so item/entry
// titles are extracted with regexes. Crude, but plenty for "are there
// new titles since last check?".
function extractItemTitles(xml, max = 20) {
    const titles = [];
    const src = String(xml || "").slice(0, 1_000_000); // bound regex work
    const itemRe = /<(item|entry)[\s>][\s\S]*?<\/\1\s*>/gi;
    let m;
    while ((m = itemRe.exec(src)) && titles.length < max) {
        const t = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(m[0]);
        if (!t) continue;
        const title = t[1]
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
            .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
            .replace(/&amp;/g, "&")
            .trim();
        if (title) titles.push(title);
    }
    return titles;
}

async function checkForNewArticles() {
    try {
        const data = await chrome.storage.local.get(["subscriptions", "lastCheckedArticles"]);
        const subs = data.subscriptions || [];
        const lastChecked = data.lastCheckedArticles || {};

        if (subs.length === 0) return;

        const updatedChecked = { ...lastChecked };

        // Check feeds in parallel; each has its own timeout.
        const results = await Promise.allSettled(subs.map(async (sub) => {
            let safeUrl = null;
            try {
                const u = new URL(sub.url);
                if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.toString();
            } catch { /* ignore invalid URL */ }
            if (!safeUrl) {
                console.log(`Skipping unsafe feed URL: ${sub.url}`);
                return 0;
            }

            const response = await fetch(safeUrl, { signal: AbortSignal.timeout(10000) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const text = await response.text();

            const currentTitles = extractItemTitles(text);
            const previousTitles = lastChecked[safeUrl] || [];
            const newArticles = currentTitles.filter(t => !previousTitles.includes(t));

            updatedChecked[safeUrl] = currentTitles;
            return newArticles.length;
        }));

        let totalNew = 0;
        results.forEach((r, i) => {
            if (r.status === "fulfilled") totalNew += r.value;
            else console.log(`Feed check failed for ${subs[i].url}:`, r.reason?.message);
        });

        await chrome.storage.local.set({ lastCheckedArticles: updatedChecked });

        // Update global badge with new article count
        if (totalNew > 0) {
            chrome.action.setBadgeText({ text: totalNew.toString() });
            chrome.action.setBadgeBackgroundColor({ color: "#22c55e" }); // Green for new articles
            chrome.action.setTitle({ title: `Prism Reader — ${totalNew} new article${totalNew > 1 ? 's' : ''}!` });
        }
    } catch (e) {
        console.error("Feed check error:", e);
    }
}

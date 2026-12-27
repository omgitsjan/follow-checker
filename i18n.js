/**
 * UI strings – English default, German optional.
 * Used by popup.js via t("key", { vars }).
 */
const I18N = {
  en: {
    appTitle: "Follow Checker",
    tagline: "No API · your session only",
    settings: "Settings",
    settingsTitle: "Settings",
    language: "Language",
    openSource: "Open source",
    openSourceDesc: "View code on GitHub",
    tipMe: "Tip me",
    tipMeDesc: "Support via PayPal",
    close: "Close",
    cancel: "Cancel",
    undo: "Undo",
    startAnalysis: "Start analysis",
    refresh: "Refresh",
    refreshTitle: "Run a new analysis of the open tab",

    firstRunTitle: "Who doesn’t follow you back?",
    firstRunStep1: "Open a site and log in:",
    firstRunStep2: "Stay on that tab, open Follow Checker again and tap “Start analysis”.",
    firstRunStep3:
      "Leave the tab open until the lists are ready. This is slow on purpose, to protect your account.",

    tipModalTitle: "Run the analysis again?",
    tipModalBody:
      "Every run loads your full lists again. Many runs in a short time raise the risk that the site limits your account.",
    tipModalContinue: "Run again",
    tipModalTip: "Like the tool? Leave a tip",

    sectionsLabel: "Sections",
    listsLabel: "Lists",
    navRelationships: "Relationships",
    navAnalytics: "Analytics",
    navBots: "Bots",
    following: "Following",
    followers: "Followers",
    tabMutual: "Mutual",
    tabNotBack: "Not following back",
    tabNotMe: "You don’t follow",
    searchPlaceholder: "Search username…",
    searchLabel: "Search this list",
    botSearchLabel: "Search suspected bots",
    export: "Export",
    exportTitle: "Export as JSON",
    noSearchResults: "No matches for your search.",
    emptyList: "No entries in this list.",
    private: "private",
    footer:
      "Unofficial. Lists use your logged-in session. No external servers. Private accounts get a follow request instead of an instant follow.",

    resultMeta: "{platform} · @{user} · {age}",
    resultMetaNoUser: "{platform} · {age}",
    ageNow: "just now",
    hintOtherPlatform: "Open tab: {platform}{who}. Refresh analyses that one.",
    hintOtherAccount: "{platform} tab: other account{who}. Refresh analyses that one.",

    openProfile: "Open profile: @{user}",
    unfollow: "Unfollow",
    follow: "Follow",
    removeFollower: "Remove",
    unfollowUser: "Unfollow @{user}",
    followUser: "Follow @{user}",
    removeFollowerUser: "Remove @{user} from your followers",
    openToUnfollow: "Unfollow ↗",
    openToRemove: "Remove ↗",
    openToFollow: "Follow ↗",
    openToUnfollowUser: "Unfollow @{user}: opens the profile, you unfollow there",
    openToRemoveUser: "Remove @{user} from your followers: opens the profile, you remove them there",
    openToFollowUser: "Follow @{user}: opens the profile, you follow there",
    markUnfollowed: "Mark unfollowed",
    markRemoved: "Mark removed",
    markFollowed: "Mark followed",
    markUnfollowedUser: "Mark unfollowed: @{user}. Only updates this list, after you did it on the site.",
    markRemovedUser: "Mark removed: @{user}. Only updates this list, after you did it on the site.",
    markFollowedUser: "Mark followed: @{user}. Only updates this list, after you did it on the site.",
    confirmAction: "Sure?",
    confirmUnfollowUser: "Sure? Press again to unfollow @{user}",
    confirmRemoveUser: "Sure? Press again to remove @{user} from your followers",
    actionDone: "Done ✓",
    requested: "Requested",

    followRequestSent: "Follow request sent to <strong>@{user}</strong>.",
    unfollowed: "Unfollowed <strong>@{user}</strong>.",
    nowFollowing: "You now follow <strong>@{user}</strong>.",
    followerRemoved: "Removed <strong>@{user}</strong> from your followers.",
    openedToUnfollow:
      "Opened <strong>@{user}</strong>. Unfollow them on the page, then tap “Mark unfollowed”.",
    openedToRemove:
      "Opened <strong>@{user}</strong>. Remove them on the page, then tap “Mark removed”.",
    openedToFollow:
      "Opened <strong>@{user}</strong>. Follow them on the page, then tap “Mark followed”.",
    markedUnfollowed:
      "Marked <strong>@{user}</strong> as unfollowed. Only in this list, a new analysis confirms it.",
    markedRemoved:
      "Marked <strong>@{user}</strong> as removed. Only in this list, a new analysis confirms it.",
    markedFollowed:
      "Marked <strong>@{user}</strong> as followed. Only in this list, a new analysis confirms it.",
    markUndone: "Mark for <strong>@{user}</strong> undone.",

    noTabForPlatform:
      "No {platform} tab is open. These lists belong to {platform}. Open it, log in and try again.",
    accountUnknown:
      "Could not check which {platform} account is logged in, so nothing was sent. Reload the {platform} tab and try again.",
    accountMismatch:
      "These lists belong to <strong>@{user}</strong>, but the {platform} tab uses another account{who}. Nothing was sent. Switch to @{user} or refresh.",
    resultChanged: "The lists changed in the meantime. Check the current list before you go on.",
    actionFailed: "The action failed.",
    openSiteFirst:
      "Open a tab with <strong>Instagram</strong>, <strong>GitHub</strong> or <strong>Bluesky</strong>, log in and start again.",
    reloadTab: "Reload the {platform} tab, then try again.",
    unknownError: "Unknown error",

    doneSummary:
      "Done: <strong>{notBack}</strong> not following back · <strong>{notMe}</strong> you don’t follow · <strong>{mutual}</strong> mutual.",
    connecting: "Connecting to the website tab…",
    loadingLists: "Loading lists…",
    progressLabel: "Analysis progress",
    progressAccount: "Account: @{user}",
    progressFollowing: "Following loaded: {loaded}",
    progressFollowingOf: "Following loaded: {loaded} of about {total}",
    progressFollowers: "Followers loaded: {loaded}",
    progressFollowersOf: "Followers loaded: {loaded} of about {total}",
    progressEnrich: "Checking profiles for bot scores: {enriched} of {total}",
    progressNote:
      "Slow on purpose, to protect your account. You can close this window. Just keep the {platform} tab open.",
    cancelling: "Cancelling…",
    cancelFailed: "Could not reach the {platform} tab. Close or reload that tab to stop the analysis.",
    analysisInProgress: "Analysis in progress on {platform}…",
    lastRunFailed: "Last {platform} analysis failed: {error}",
    lastRunKeptHint: "The previous result is still shown.",
    lastRunInterrupted:
      "The last {platform} analysis was interrupted (tab closed or reloaded). Start again when ready.",
    editStale:
      "Your local change was not saved: a newer analysis was stored meanwhile. The current result is shown.",
    editNotSaved:
      "Your local change was not saved (extension background not reachable or storage full). It is only shown until the popup closes.",

    errRateLimited: "{platform} is slowing your account down (too many requests).",
    errBlocked:
      "{platform} restricted an action or wants a confirmation. Open {platform} and deal with any notice there first.",
    errLogin: "You are not logged in to {platform}. Log in on that tab, then try again.",
    errCooldownRecent:
      "The last analysis was too recent. A pause between runs protects your account.",
    errCooldownBlocked: "{platform} recently limited or refused a request. This pause protects your account.",
    errTooLarge:
      "Your lists are too large to load without risking your account, so nothing was analysed. Trying again will not change that. Use the search in the lists on {platform} itself.",
    errActionWait: "Direct actions need a short pause in between.",
    errActionLimit: "The limit for direct actions is reached. It protects your account.",
    errBusy: "An analysis is running on {platform}. Wait until it has finished.",
    errCancelled: "Analysis cancelled.",
    waitUntil: "Please wait until {time}.",
    waitOver: "The pause is over, you can try again.",
    waitLater: "Wait a few hours before you try again.",

    analyticsHint: "Charts from your last analysis lists only, no extra profile lookups.",
    needAnalysisFirst: "Run an analysis first to see charts and bot scores.",
    chartFollowingTitle: "Your following",
    chartFollowersTitle: "Your followers",
    chartNetworkTitle: "Relationship mix",
    chartAudienceTitle: "Audience balance",
    chartAudienceCenter: "Lists",
    chartPrivacyTitle: "Followers · private",
    chartVerifiedTitle: "Following · verified",
    chartBotRiskTitle: "Followers · bot risk",
    chartMutual: "Mutual",
    chartNotBack: "Not following back",
    chartNotMe: "You don’t follow",
    chartPublic: "Public",
    chartPrivate: "Private",
    chartVerified: "Verified",
    chartNotVerified: "Not verified",
    chartFlagged: "Flagged",
    chartRiskHigh: "High (≥55)",
    chartRiskMid: "Elevated (30–54)",
    chartRiskFlagged: "Flagged (25–29)",
    chartRiskClean: "Low (<25)",
    metricMutualRate: "Mutual rate",
    metricNotBackRate: "Not-back rate",
    metricOneWayFollowers: "One-way followers",
    metricBotFlagged: "Bot-flagged",

    botsHint:
      "<strong>Heuristic only</strong>, not proof of bots. Your followers with a risk score of 25 or more, highest first.",
    botsNoneAboveThreshold: "No followers with a risk score of 25 or more. Looking good!",
    botNeedFollowers: "No followers loaded yet.",
    botScore: "Score {n}",
    botFollowers: "{n} followers",
    botFollowing: "follows {n}",
    botReason_no_or_anonymous_pic: "no profile picture",
    botReason_verified_dampened: "verified",
    botReason_digit_heavy_username: "many digits in name",
    botReason_name_plus_digits: "name plus number",
    botReason_zero_posts: "no posts",
    botReason_very_few_posts: "hardly any posts",
    botReason_zero_followers_many_following: "no followers, follows many",
    botReason_extreme_following_ratio: "follows far more than followers",
    botReason_high_following_ratio: "follows more than followers",
    botReason_mass_following: "follows thousands",
    botReason_high_following_unknown_followers: "follows very many",
    botReason_private_empty: "private and empty",
    botReason_empty_display_name: "no display name",

    actionMode: "Follow, unfollow, remove",
    unfollowSafe: "Safe",
    unfollowDirect: "Direct",
    unfollowSafeHelp:
      "Buttons open the profile and you follow, unfollow or remove there yourself. The site only sees a normal visit, no action from this extension.",
    unfollowDirectHelp:
      "The extension follows, unfollows and removes through the site. That can look like a bot and get your account limited. Instagram only: GitHub and Bluesky always open the profile.",
    detailedBotScores: "More precise bot scores",
    detailedBotScoresHelp:
      "Looks up to 20 extra profiles per analysis. That is a higher risk for your account and takes longer. Instagram only.",
  },
  de: {
    appTitle: "Follow Checker",
    tagline: "Ohne API · nur deine Session",
    settings: "Einstellungen",
    settingsTitle: "Einstellungen",
    language: "Sprache",
    openSource: "Open Source",
    openSourceDesc: "Code auf GitHub ansehen",
    tipMe: "Trinkgeld",
    tipMeDesc: "Support per PayPal",
    close: "Schließen",
    cancel: "Abbrechen",
    undo: "Rückgängig",
    startAnalysis: "Analyse starten",
    refresh: "Aktualisieren",
    refreshTitle: "Neue Analyse des offenen Tabs starten",

    firstRunTitle: "Wer folgt dir nicht zurück?",
    firstRunStep1: "Öffne eine Seite und logge dich ein:",
    firstRunStep2:
      "Bleib auf dem Tab, öffne Follow Checker erneut und tippe auf „Analyse starten“.",
    firstRunStep3:
      "Lass den Tab offen, bis die Listen fertig sind. Das ist absichtlich langsam, um deinen Account zu schützen.",

    tipModalTitle: "Analyse erneut starten?",
    tipModalBody:
      "Jeder Lauf lädt deine kompletten Listen neu. Viele Läufe in kurzer Zeit erhöhen das Risiko, dass die Seite deinen Account einschränkt.",
    tipModalContinue: "Erneut starten",
    tipModalTip: "Gefällt dir das Tool? Trinkgeld geben",

    sectionsLabel: "Bereiche",
    listsLabel: "Listen",
    navRelationships: "Beziehungen",
    navAnalytics: "Analytics",
    navBots: "Bots",
    following: "Following",
    followers: "Follower",
    tabMutual: "Gegenseitig",
    tabNotBack: "Folgt nicht zurück",
    tabNotMe: "Ich folge nicht",
    searchPlaceholder: "Username suchen…",
    searchLabel: "In dieser Liste suchen",
    botSearchLabel: "Verdächtige Bots durchsuchen",
    export: "Export",
    exportTitle: "Als JSON exportieren",
    noSearchResults: "Keine Treffer für die Suche.",
    emptyList: "Keine Einträge in dieser Liste.",
    private: "privat",
    footer:
      "Inoffiziell. Listen über deine eingeloggte Session. Keine externen Server. Private Accounts bekommen eine Anfrage, statt dass du ihnen sofort folgst.",

    resultMeta: "{platform} · @{user} · {age}",
    resultMetaNoUser: "{platform} · {age}",
    ageNow: "gerade eben",
    hintOtherPlatform: "Offener Tab: {platform}{who}. Aktualisieren analysiert diesen.",
    hintOtherAccount: "{platform}-Tab: anderer Account{who}. Aktualisieren analysiert diesen.",

    openProfile: "Profil öffnen: @{user}",
    unfollow: "Entfolgen",
    follow: "Folgen",
    removeFollower: "Entfernen",
    unfollowUser: "Entfolgen: @{user}",
    followUser: "Folgen: @{user}",
    removeFollowerUser: "Entfernen: @{user} aus deinen Followern",
    openToUnfollow: "Entfolgen ↗",
    openToRemove: "Entfernen ↗",
    openToFollow: "Folgen ↗",
    openToUnfollowUser: "Entfolgen: @{user}. Öffnet das Profil, du entfolgst dort selbst",
    openToRemoveUser: "Entfernen: @{user} aus deinen Followern. Öffnet das Profil, du entfernst dort selbst",
    openToFollowUser: "Folgen: @{user}. Öffnet das Profil, du folgst dort selbst",
    markUnfollowed: "Als entfolgt markieren",
    markRemoved: "Als entfernt markieren",
    markFollowed: "Als gefolgt markieren",
    markUnfollowedUser:
      "Als entfolgt markieren: @{user}. Ändert nur diese Liste, nachdem du es auf der Seite erledigt hast.",
    markRemovedUser:
      "Als entfernt markieren: @{user}. Ändert nur diese Liste, nachdem du es auf der Seite erledigt hast.",
    markFollowedUser:
      "Als gefolgt markieren: @{user}. Ändert nur diese Liste, nachdem du es auf der Seite erledigt hast.",
    confirmAction: "Sicher?",
    confirmUnfollowUser: "Sicher? Nochmal drücken, um @{user} zu entfolgen",
    confirmRemoveUser: "Sicher? Nochmal drücken, um @{user} aus deinen Followern zu entfernen",
    actionDone: "Erledigt ✓",
    requested: "Angefragt",

    followRequestSent: "Follow-Anfrage an <strong>@{user}</strong> gesendet.",
    unfollowed: "<strong>@{user}</strong> entfolgt.",
    nowFollowing: "Du folgst jetzt <strong>@{user}</strong>.",
    followerRemoved: "<strong>@{user}</strong> aus deinen Followern entfernt.",
    openedToUnfollow:
      "Profil von <strong>@{user}</strong> geöffnet. Entfolge dort selbst, dann tippe auf „Als entfolgt markieren“.",
    openedToRemove:
      "Profil von <strong>@{user}</strong> geöffnet. Entferne die Person dort selbst, dann tippe auf „Als entfernt markieren“.",
    openedToFollow:
      "Profil von <strong>@{user}</strong> geöffnet. Folge dort selbst, dann tippe auf „Als gefolgt markieren“.",
    markedUnfollowed:
      "<strong>@{user}</strong> als entfolgt markiert. Nur in dieser Liste, eine neue Analyse bestätigt es.",
    markedRemoved:
      "<strong>@{user}</strong> als entfernt markiert. Nur in dieser Liste, eine neue Analyse bestätigt es.",
    markedFollowed:
      "<strong>@{user}</strong> als gefolgt markiert. Nur in dieser Liste, eine neue Analyse bestätigt es.",
    markUndone: "Markierung für <strong>@{user}</strong> rückgängig gemacht.",

    noTabForPlatform:
      "Kein {platform}-Tab offen. Diese Listen gehören zu {platform}. Öffne die Seite, logge dich ein und versuch es erneut.",
    accountUnknown:
      "Es ließ sich nicht prüfen, welcher {platform}-Account eingeloggt ist. Deshalb wurde nichts gesendet. Lade den {platform}-Tab neu und versuch es erneut.",
    accountMismatch:
      "Diese Listen gehören zu <strong>@{user}</strong>, im {platform}-Tab ist aber ein anderer Account{who} aktiv. Es wurde nichts gesendet. Wechsle zu @{user} oder aktualisiere.",
    resultChanged: "Die Listen haben sich inzwischen geändert. Prüf die aktuelle Liste, bevor du weitermachst.",
    actionFailed: "Die Aktion ist fehlgeschlagen.",
    openSiteFirst:
      "Öffne einen Tab mit <strong>Instagram</strong>, <strong>GitHub</strong> oder <strong>Bluesky</strong>, logge dich ein und starte erneut.",
    reloadTab: "Lade den {platform}-Tab neu und versuch es erneut.",
    unknownError: "Unbekannter Fehler",

    doneSummary:
      "Fertig: <strong>{notBack}</strong> folgen nicht zurück · <strong>{notMe}</strong> folgst du nicht · <strong>{mutual}</strong> gegenseitig.",
    connecting: "Verbinde mit dem Website-Tab…",
    loadingLists: "Listen werden geladen…",
    progressLabel: "Fortschritt der Analyse",
    progressAccount: "Account: @{user}",
    progressFollowing: "Following geladen: {loaded}",
    progressFollowingOf: "Following geladen: {loaded} von etwa {total}",
    progressFollowers: "Follower geladen: {loaded}",
    progressFollowersOf: "Follower geladen: {loaded} von etwa {total}",
    progressEnrich: "Profile für Bot-Scores werden geprüft: {enriched} von {total}",
    progressNote:
      "Absichtlich langsam, um deinen Account zu schützen. Du kannst dieses Fenster schließen. Lass nur den {platform}-Tab offen.",
    cancelling: "Wird abgebrochen…",
    cancelFailed:
      "Der {platform}-Tab ist nicht erreichbar. Schließ den Tab oder lade ihn neu, um die Analyse zu stoppen.",
    analysisInProgress: "Analyse läuft auf {platform}…",
    lastRunFailed: "Letzte {platform}-Analyse fehlgeschlagen: {error}",
    lastRunKeptHint: "Das vorherige Ergebnis bleibt sichtbar.",
    lastRunInterrupted:
      "Die letzte {platform}-Analyse wurde unterbrochen (Tab geschlossen oder neu geladen). Starte sie bei Bedarf neu.",
    editStale:
      "Deine lokale Änderung wurde nicht gespeichert: Inzwischen liegt eine neuere Analyse vor. Das aktuelle Ergebnis wird angezeigt.",
    editNotSaved:
      "Deine lokale Änderung wurde nicht gespeichert (Erweiterungs-Hintergrund nicht erreichbar oder Speicher voll). Sie ist nur sichtbar, bis das Popup schließt.",

    errRateLimited: "{platform} bremst deinen Account aus (zu viele Anfragen).",
    errBlocked:
      "{platform} hat eine Aktion eingeschränkt oder will eine Bestätigung. Öffne {platform} und kümmere dich zuerst um den Hinweis dort.",
    errLogin: "Du bist bei {platform} nicht eingeloggt. Logge dich in dem Tab ein und versuch es erneut.",
    errCooldownRecent:
      "Die letzte Analyse ist noch zu frisch. Eine Pause zwischen den Läufen schützt deinen Account.",
    errCooldownBlocked:
      "{platform} hat kürzlich eine Anfrage begrenzt oder abgelehnt. Diese Pause schützt deinen Account.",
    errTooLarge:
      "Deine Listen sind zu groß, um sie ohne Risiko für deinen Account zu laden. Es wurde nichts analysiert, und ein neuer Versuch ändert daran nichts. Nutze die Suche in den Listen direkt auf {platform}.",
    errActionWait: "Zwischen direkten Aktionen ist eine kurze Pause nötig.",
    errActionLimit: "Das Limit für direkte Aktionen ist erreicht. Es schützt deinen Account.",
    errBusy: "Auf {platform} läuft gerade eine Analyse. Warte, bis sie fertig ist.",
    errCancelled: "Analyse abgebrochen.",
    waitUntil: "Bitte warte bis {time}.",
    waitOver: "Die Pause ist vorbei, du kannst es erneut versuchen.",
    waitLater: "Warte ein paar Stunden, bevor du es erneut versuchst.",

    analyticsHint: "Diagramme nur aus deiner letzten Analyse, keine extra Profil-Lookups.",
    needAnalysisFirst: "Starte zuerst eine Analyse, um Diagramme und Bot-Scores zu sehen.",
    chartFollowingTitle: "Dein Following",
    chartFollowersTitle: "Deine Follower",
    chartNetworkTitle: "Beziehungs-Mix",
    chartAudienceTitle: "Audience-Balance",
    chartAudienceCenter: "Listen",
    chartPrivacyTitle: "Follower · privat",
    chartVerifiedTitle: "Following · verifiziert",
    chartBotRiskTitle: "Follower · Bot-Risiko",
    chartMutual: "Gegenseitig",
    chartNotBack: "Folgt nicht zurück",
    chartNotMe: "Du folgst nicht",
    chartPublic: "Öffentlich",
    chartPrivate: "Privat",
    chartVerified: "Verifiziert",
    chartNotVerified: "Nicht verifiziert",
    chartFlagged: "Markiert",
    chartRiskHigh: "Hoch (≥55)",
    chartRiskMid: "Erhöht (30–54)",
    chartRiskFlagged: "Markiert (25–29)",
    chartRiskClean: "Niedrig (<25)",
    metricMutualRate: "Gegenseitig-Rate",
    metricNotBackRate: "Nicht-zurück-Rate",
    metricOneWayFollowers: "Einseitige Follower",
    metricBotFlagged: "Bot-markiert",

    botsHint:
      "<strong>Nur Heuristik</strong>, kein Beweis für Bots. Deine Follower mit Risiko-Score ab 25, höchster zuerst.",
    botsNoneAboveThreshold: "Keine Follower mit Risiko-Score ab 25. Sieht gut aus!",
    botNeedFollowers: "Noch keine Follower geladen.",
    botScore: "Score {n}",
    botFollowers: "{n} Follower",
    botFollowing: "folgt {n}",
    botReason_no_or_anonymous_pic: "kein Profilbild",
    botReason_verified_dampened: "verifiziert",
    botReason_digit_heavy_username: "viele Ziffern im Namen",
    botReason_name_plus_digits: "Name plus Zahl",
    botReason_zero_posts: "keine Posts",
    botReason_very_few_posts: "kaum Posts",
    botReason_zero_followers_many_following: "keine Follower, folgt vielen",
    botReason_extreme_following_ratio: "folgt weit mehr als Follower",
    botReason_high_following_ratio: "folgt mehr als Follower",
    botReason_mass_following: "folgt Tausenden",
    botReason_high_following_unknown_followers: "folgt sehr vielen",
    botReason_private_empty: "privat und leer",
    botReason_empty_display_name: "kein Anzeigename",

    actionMode: "Folgen, Entfolgen, Entfernen",
    unfollowSafe: "Safe",
    unfollowDirect: "Direkt",
    unfollowSafeHelp:
      "Buttons öffnen das Profil, und du folgst, entfolgst oder entfernst dort selbst. Die Seite sieht nur einen normalen Besuch, keine Aktion der Erweiterung.",
    unfollowDirectHelp:
      "Die Erweiterung folgt, entfolgt und entfernt direkt über die Website. Das kann wie ein Bot wirken und deinen Account einschränken. Nur Instagram: GitHub und Bluesky öffnen immer das Profil.",
    detailedBotScores: "Genauere Bot-Scores",
    detailedBotScoresHelp:
      "Ruft bis zu 20 zusätzliche Profile pro Analyse ab. Das ist ein höheres Risiko für deinen Account und dauert länger. Nur Instagram.",
  },
};

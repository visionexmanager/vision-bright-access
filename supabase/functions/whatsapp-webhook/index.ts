// WhatsApp Cloud API webhook → the existing Visionex assistant.
//
// This is the only new surface the WhatsApp AI needs. It does not introduce an
// AI: it looks up "whatsapp-support" in the same assistant registry the site
// uses and streams it through the same provider layer and the same
// OPENAI_API_KEY. No new vendor, no second model configuration.
//
// It stays inert until the Meta credentials below exist, and it never trusts a
// request it cannot cryptographically attribute to Meta.
//
// Required Edge Function secrets (none are committed anywhere):
//   WHATSAPP_VERIFY_TOKEN   - any random string; also typed into the Meta console
//   WHATSAPP_APP_SECRET     - Meta app secret, used to verify X-Hub-Signature-256
//   WHATSAPP_TOKEN          - permanent access token for the sending number
//   WHATSAPP_PHONE_NUMBER_ID- the Cloud API phone number id

import { createClient } from "npm:@supabase/supabase-js@2";
import { recordSecurityEvent } from "../_shared/securityGuard.ts";
import { getAssistant } from "../_shared/assistants.ts";
import { decideOrder, formatOrderList, listPendingOrders, parseOrderCommand } from "../_shared/ownerOrders.ts";
import { isBareOrdersReply, ownerOrderEditMessage, ownerOrderMessage, parseOrderButton, parseOrderEdit } from "../_shared/subscriptionOrderNotices.ts";
import {
  ISP_PENDING_MINUTES,
  ispAwaitsPassword,
  ispCategoriesMessage,
  ispCategoryMessage,
  ispConfirmMessage,
  ispExpiringPicker,
  ispFollowUp,
  ISP_RECENT_MAX,
  ispRecentNext,
  ispRecentResult,
  ispReminderMessage,
  type IspResult,
  ispResultText,
  ispSpeedsMessage,
  ispStep,
  parseIspCommand,
  parseIspTap,
  type IspInput,
  type IspLang,
  type IspPending,
} from "../_shared/whatsappIspOwner.ts";
import { ispDue, ispExecutor } from "../_shared/whatsappIspBridge.ts";
import { ispNamedMove, ispTypedMove, parseIspTyped, type IspTyped } from "../_shared/whatsappIspCommand.ts";
import {
  ISP_STAFF_ACTIONS,
  ISP_STAFF_MAX,
  ispSenderDigits,
  ispStaffAnswer,
  ispStaffPreview,
  ispStaffKey,
  ispStaffNumber,
  ispStaffStep,
  parseIspStaffCommand,
  type IspStaffCommand,
} from "../_shared/whatsappIspStaff.ts";
import { ispReminderStatus, ispReminderStore, ispSavePayNumber } from "../_shared/whatsappIspReminder.ts";
import { ispNoticedRecently, ispNoticeRemember, ispOwnerNotice, type IspNoticeKind } from "../_shared/whatsappIspNotice.ts";
import { notifyBuyerByReference, notifyOwnerOfOrder } from "../_shared/subscriptionOrderNotify.ts";
import { ownerActorId } from "../_shared/ownerContentActions.ts";
import {
  createEmbedding,
  streamChatCompletionWithFallback,
  structuredCompletionWithFallback,
  ProviderError,
} from "../_shared/aiProvider.ts";
import {
  continuityDirective,
  continuityStart,
  isReplayable,
  summaryIsFresh,
} from "../_shared/whatsappContinuity.ts";
import {
  budgetTurns,
  clampReply,
  collectStream,
  detectLanguage,
  detectLanguageCode,
  languageDirective,
  LANGUAGE_ENDONYM,
  replyLanguage,
  extractMessages,
  type IncomingMessage,
  failureNotice,
  handoverNotice,
  isSupportedLanguage,
  rateLimitDecision,
  rateLimitNotice,
  RATE_LIMIT_COOLDOWN_MS,
  RATE_LIMIT_PER_MINUTE,
  REPEAT_LIMIT,
  needsSummary,
  redactSummary,
  replySignalsHandover,
  SUMMARY_INSTRUCTION,
  summaryPreamble,
  sendWhatsAppLocation,
  sendWhatsAppInteractive,
  sendWhatsAppText,
  unsupportedTypeNotice,
  userAskedForHuman,
  verifySignature,
  BUSINESS_ACCOUNT_SETTING,
  businessAccountIdOf,
} from "../_shared/whatsapp.ts";
import { downloadMedia, mediaFailureNotice } from "../_shared/whatsappMedia.ts";
import {
  CONVERTIBLE_IMAGE_MIMES,
  isImageMime,
  normaliseImage,
} from "../_shared/whatsappImageNormalise.ts";
import { transcribeVoice, transcriptionFailureNotice } from "../_shared/whatsappTranscribe.ts";
import { recordSttAttempts } from "../_shared/providerRecording.ts";
import {
  understandDocument,
  understandImage,
  describeTargetsFor,
  understandVideo,
  VIDEO_READING_AVAILABLE,
} from "../_shared/whatsappUnderstand.ts";
import {
  emptyDocumentNotice,
  encryptedDocumentNotice,
  MAX_VIDEO_BYTES,
  noReaderNotice,
  scannedPdfNotice,
  unreadableNotice,
  unsupportedDocumentNotice,
  videoTooLongNotice,
} from "../_shared/whatsappAttachments.ts";
import {
  fetchNearby,
  searchNearby,
  SEARCH_RADIUS_M,
  fetchWeather,
  geocodePlace,
  NEARBY_RADIUS_M,
  reverseGeocode,
} from "../_shared/whatsappGeo.ts";
import { lookupLocalPlace, nearestLocalCity } from "../_shared/whatsappPlaceIndex.ts";
import {
  asksForEmergencyCare,
  asksToExplainReport,
  EMERGENCY_CATEGORY,
  reportPrompt,
} from "../_shared/whatsappHealth.ts";
import {
  MEDICINE_TIMEOUT_MS,
  medicineHeading,
  parseMedicineRequest,
  readApproximate,
  readLabel,
  readRxName,
  renderPrompt,
  sourceBlock,
  withDisclaimer,
} from "../_shared/whatsappMedicines.ts";
import {
  asksWhereAmI,
  formatNearby,
  formatWhereYouAre,
  geocodeUnavailableNotice,
  isUsableCoordinate,
  LOCATION_TTL_MS,
  locationNeededNotice,
  nearbyHint,
  nearbyRowSubtitle,
  parseFindPlaceRequest,
  parseNearbyRequest,
  parsePlaceSelection,
  type PlaceDescription,
  placeLabel,
  placeRowId,
  placeLookupFailedNotice,
  formatPlaceFound,
  shortPlaceLabel,
} from "../_shared/whatsappLocation.ts";
import {
  formatIvxProgress,
  formatIvxQuestion,
  formatIvxResult,
  ivxNotLinkedNotice,
  ivxNothingNotice,
  ivxTutorDirective,
  type IvxTutorBrief,
  parseIvxIntent,
  parseIvxSubject,
  resolveIvxAnswer,
} from "../_shared/whatsappIvx.ts";
import {
  asksAboutPlan,
  type Entitlement,
  type MeteredKind,
  planLimitNotice,
  planStatusNotice,
  planWarningNotice,
  readEntitlement,
  shouldWarn,
  UNKNOWN_ENTITLEMENT,
  gateAllowsAccountTurn,
  subscriptionRequiredNotice,
} from "../_shared/whatsappEntitlements.ts";
import { isAuthorized, PRICING_URL, requireActiveSubscription } from "../_shared/subscriptionGate.ts";
import {
  asksForVoice, asksForVoiceCode, ownerVoiceRequest, parseVoiceCommand, parseVoiceDecision, VOICE_LOST_ID, VOICE_URL, voiceOffer, voicePlan, voiceText,
} from "../_shared/voiceSales.ts";
import {
  asksForReader, asksForReaderCode, ownerReaderRequest, parseReaderCommand, parseReaderDecision, READER_URL, readerOffer,
  readerOnSale, readerPlan, readerText,
} from "../_shared/readerSales.ts";
import { runChatSignupTurn, signupOfferText } from "../_shared/chatSignup.ts";
import { smartFreeReply } from "../_shared/chatFreeMemory.ts";
import { isFieldValue, languageFor, signupLanguage } from "../_shared/chatLanguage.ts";
import { runTrialLane } from "../_shared/whatsappTrialLane.ts";
import { type FreeServiceDeps, runFreeServiceTurn, sendAdviceWithMenu } from "../_shared/whatsappFreeServices.ts";
import {
  formatWeather,
  parseWeatherRequest,
  placeNotFoundNotice,
  weatherNeedsPlaceNotice,
  weatherUnavailableNotice,
} from "../_shared/whatsappWeather.ts";
import {
  fetchRates,
  formatBoard,
  formatConversion,
  liveAppendix,
  liveSay,
  type LiveSources,
  parseLiveRequest,
  ratesUnavailable,
} from "../_shared/whatsappSiteLive.ts";
import {
  bazaarUnavailableNotice,
  browseNotice,
  formatListings,
  noListingsNotice,
  parseBazaarRequest,
  sellGuidance,
  type BazaarListing,
} from "../_shared/whatsappBazaar.ts";
import {
  formatSourcedOffers,
  readSourcedOffers,
  productNotFoundDirective,
  storeSearchLinks,
} from "../_shared/whatsappSourcing.ts";
import { handleSourceProducts } from "../_shared/sourcing/handler.ts";
import {
  formatStations,
  parseRadioRequest,
  radioUnavailableNotice,
  readStations,
} from "../_shared/whatsappRadio.ts";
import {
  hasPreferenceChange,
  parsePreferenceRequest,
  preferenceConfirmation,
  voiceModeExplainer,
  verbosityDirective,
} from "../_shared/whatsappPreferences.ts";
import { DOC_CONVERT_MIMES, docSourceFormat, parseDocConvertRequest } from "../_shared/whatsappDocConvert.ts";
import {
  buildTravelRequest,
  directLinks,
  featureFor,
  isDeskKind,
  looksLikeItinerary,
  parseDeskKind,
  parseRouteChoice,
  readDetails,
  TRAVEL_DETAILS_STEP,
  TRAVEL_ROUTE_STEP,
} from "../_shared/whatsappTravel.ts";
import {
  ACCOUNT_CODE_STEP,
  ACCOUNT_EMAIL_STEP,
  ACCOUNT_FEATURE,
  DELETE_CONFIRM_STEP,
  DELETE_REASON_STEP,
  formatOrders,
  generateLinkCode,
  hashLinkCode,
  isAccountStep,
  isDeleteConfirmation,
  LINK_CODE_TTL_MINUTES,
  normaliseEmail,
  ORDER_PAGE,
  parseAccountIntent,
  readDeleteReasonText,
  readLinkCode,
  readOrders,
  sendLinkCodeEmail,
} from "../_shared/whatsappIdentity.ts";
import { accountButtons, isAccountTap, textForAccountTap, type AccountButtonSet } from "../_shared/whatsappAccountButtons.ts";
import { sendSupportMail, SUPPORT_INBOX, supportNotice, userReceipt } from "../_shared/accountDeletion.ts";
import {
  formatStory,
  KIDS_ID_PREFIX,
  KIDS_LIST_SIZE,
  KIDS_URL,
  kidsRowId,
  orderForLanguage,
  parseKidsRequest,
  parseKidsSelection,
  readPages,
  readStories,
  storyRowSubtitle,
} from "../_shared/whatsappKids.ts";
import {
  articleText,
  type NewsArticle,
  formatArticle,
  NEWS_EXCLUDED_CATEGORY,
  NEWS_ID_PREFIX,
  NEWS_LIST_SIZE,
  NEWS_URL,
  newsBulletin,
  dailyDigest,
  digestCategories,
  parseNewsAsk,
  parseNewsSelection,
  readArticles,
} from "../_shared/whatsappNews.ts";
import {
  formatService,
  HUB_ID_PREFIX,
  parseHubSelection,
  parseServiceSelection,
  parseServicesRequest,
  SERVICE_ID_PREFIX,
  searchServices,
  serviceById,
  SERVICES_URL,
} from "../_shared/whatsappServices.ts";
import {
  ARCADE_URL,
  CATEGORY_ID_PREFIX,
  CATEGORY_LIST_PREFIX,
  categoryById,
  formatGame,
  GAME_ID_PREFIX,
  gameBySlug,
  parseCategoryListSelection,
  parseCategorySelection,
  parseGameSelection,
  parseGamesRequest,
  searchGames,
} from "../_shared/whatsappGames.ts";
import {
  carriesStream,
  channelPage,
  formatChannel,
  formatChannels,
  noChannelsNotice,
  parseTvCategorySelection,
  parseTvChannelSelection,
  parseTvRequest,
  readCategories,
  readChannels,
  tvUnavailableNotice,
  TV_CATEGORY_ID_PREFIX,
  TV_CHANNEL_ID_PREFIX,
} from "../_shared/whatsappTv.ts";
import {
  fetchAudio,
  findFreeRecording,
  formatFreeRecording,
  formatLinkOnly,
  formatPreview,
  lookupSong,
  parseSongRequest,
  parseSongSelection,
  searchSongs,
  type Song,
  SONG_ID_PREFIX,
} from "../_shared/whatsappSongs.ts";
import {
  noVoicesNotice,
  readResolvedVoice,
  readVoiceOptions,
  readVoiceRowId,
  voiceChoiceRows,
  voiceGoneNotice,
  voiceNeedsAccountNotice,
  voiceSelectedNotice,
  type ResolvedVoice,
} from "../_shared/whatsappVoiceChoice.ts";
import { sendVoiceChoice } from "../_shared/whatsappInteractive.ts";
import {
  deliverReply,
  replyMedium,
  speakableText,
  SPOKEN_ANSWER_DIRECTIVE,
  speakReply,
  synthesiseSpeech,
  wantsSpokenReply,
} from "../_shared/whatsappVoiceReply.ts";
import { recordTtsInBackground } from "../_shared/ttsRecorder.ts";
import { isRegisteredPhrase, localSpeechResolver } from "../_shared/localAudio.ts";
import type { AskProvider } from "../_shared/whatsappAsk.ts";
import type { PhraseContext } from "../_shared/sharedPhrases.ts";
import { ackFor } from "../_shared/localAck.ts";
import { speechCacheStore } from "../_shared/whatsappSpeechCache.ts";
import {
  bookAskNotice,
  bookNotFoundDirective,
  formatBooks,
  type FoundBook,
  libraryBook,
  parseBookRequest,
  searchArchiveTexts,
  searchOpenLibrary,
} from "../_shared/whatsappBooks.ts";
import {
  formatMedia,
  mediaAskNotice,
  mediaNotFoundDirective,
  type MediaKind,
  parseMediaRequest,
  searchMedia,
} from "../_shared/whatsappFreeMedia.ts";
import { attachExternalFile, findExternalLinks, parseFileWish } from "../_shared/whatsappExternalFiles.ts";
import { findSourceLinks, formatSourceLinks, parseSourcesRequest } from "../_shared/whatsappSourceSearch.ts";
import {
  type Capability,
  type CatalogNode,
  childrenOf,
  isAvailable,
  type Language,
  localized,
  nodeById,
  parseDisabledFeatures,
  ROOT_ID,
} from "../_shared/whatsappCatalog.ts";
import {
  BACK_ID,
  deliverMenu,
  type Delivery,
  locationMessage,
  MENU_NOT_DELIVERED,
  type MenuDelivery,
  menuMessage,
  nearbyMessage,
  sendLanguageMenu,
  sendProfileChoice,
  sendQuestion,
  kidsMessage,
  sendGameCategories,
  sendGameMatches,
  sendGamesInCategory,
  sendNewsList,
  sendServiceHubs,
  sendServiceMatches,
  sendServicesInHub,
  sendSongList,
  sendTappable,
  sendTvCategories,
  sendTvChannels,
  type Tappable,
} from "../_shared/whatsappInteractive.ts";
import {
  isOnboarding,
  type OnboardingPrompt,
  promptsForMedium,
  onboardingYieldsTo,
  readOnboardingState,
  runOnboarding,
} from "../_shared/whatsappOnboarding.ts";
import {
  personalizationDirective,
  PROFILE_COLUMNS,
  readProfile,
  userContext,
} from "../_shared/whatsappProfile.ts";
import {
  LANGUAGE_ID_PREFIX,
  parseLanguagePage,
  parseLanguageSelection,
  type SupportedLanguage,
} from "../_shared/whatsappLanguages.ts";
import { boundSystemPrompt, describeError, MAX_SUMMARY_CHARS, boundText } from "../_shared/whatsappSafety.ts";
import {
  BRIEFING_TIMEOUT_MS,
  CLASSIFY_TIMEOUT_MS,
  claimDecision,
  isRepeatOf,
  isSendable,
  SUMMARY_TIMEOUT_MS,
  withDeadline,
} from "../_shared/whatsappReliability.ts";
import { createTelemetry, newCorrelationId, trace } from "../_shared/whatsappTelemetry.ts";
import { localCategory } from "../_shared/whatsappClassifier.ts";
import { answerLocally, localIntentMetric } from "../_shared/localIntents.ts";
import { inspectImage } from "../_shared/whatsappFileSafety.ts";
import {
  cached as geoCached,
  geocodeKey,
  type GeoCacheStore,
  nearbyKey,
  reverseKey,
  weatherKey,
} from "../_shared/whatsappGeoCache.ts";
import { say } from "../_shared/whatsappStrings.ts";
import { defaultFollowUp, followUpMessage, type FollowUpContext } from "../_shared/whatsappFollowUps.ts";
import {
  comingSoonNotice,
  type EngineMessage,
  featureErrorNotice,
  runEngine,
} from "../_shared/whatsappEngine.ts";
import { askAssistant } from "../_shared/whatsappAsk.ts";
import {
  asksToConvert,
  offeredTargets,
  parseConvertRequest,
} from "../_shared/whatsappConvertIntent.ts";
import {
  asksAboutFile,
  failedNotice,
  LEASE_SECONDS,
  MAX_ATTEMPTS,
  queuedNotice,
  waitsForTurn,
  type JobStatus,
} from "../_shared/whatsappMediaJobs.ts";
import { isQueueKey, QUEUE_KEY_HEADER, ringQueue } from "../_shared/whatsappQueueBell.ts";
import { runAudiobookJob, runMediaJob, runMontageJob, runTranslateJob } from "../_shared/whatsappMediaWorker.ts";
import {
  advanceAudiobook,
  AUDIOBOOK_OPERATION,
  audiobookJob,
  isAudiobookMusic,
  isAudiobookTap,
  isAudiobookVoice,
  MAX_AUDIOBOOK_CHARS,
  MAX_NATURAL_CHARS,
  prepareReading,
  readAudiobookDraft,
  readingLanguage,
  startAudiobook,
  startReadingOf,
  type AudiobookInput,
  type AudiobookStep,
} from "../_shared/whatsappAudiobook.ts";
import { audiobookSay } from "../_shared/whatsappAudiobookStrings.ts";
import {
  advanceMontage,
  isMontageTap,
  MONTAGE_AUDIO_MIMES,
  MONTAGE_MAX_ITEMS,
  montageBurstAllowance,
  montageDescribeAsk,
  montageDescribePrompt,
  montageDescriptions,
  sentClips,
  montageItemOf,
  montageReceived,
  montageReport,
  storedDraft,
  isCollecting,
  type MontageDraft,
  type MontageItem,
  MONTAGE_DAILY_LIMIT,
  MONTAGE_OPERATION,
  montageJobItems,
  montageJobOptions,
  montagePrompt,
  readMontageDraft,
  startMontage,
  type MontageInput,
  type MontageStep,
} from "../_shared/whatsappMontage.ts";
import { montageSay } from "../_shared/whatsappMontageStrings.ts";
import { buildDocx, DOCX_MIME } from "../_shared/docxDocument.ts";
import { documentFileName, documentFromAnswer, wantsWordDocument, WORD_DOCUMENT_DIRECTIVE } from "../_shared/whatsappWordDocument.ts";
import {
  deliverAsset,
  deliveryCaption,
  deliveryFallbackText,
  deliveryLogFields,
  type DeliveryResult,
} from "../_shared/whatsappAssetDelivery.ts";
import {
  exceedsReadAloud,
  isAwaitingTextToRead,
  parseAudioChange,
  parseReadAloud,
  readingChoices,
  pickAnswerToRead,
  readAloudNotices,
  readAloudPrompts,
  READ_ALOUD_CAPABILITY_DIRECTIVE,
  READ_ALOUD_PARTS,
  textAfterPrompt,
} from "../_shared/whatsappReadAloud.ts";
import { ASSET_CAPABILITY_DIRECTIVE, parseAssetRequest, parseImageRequest, wantsLink, wantsSend } from "../_shared/whatsappImageRequest.ts";
import { translateWithChain } from "../_shared/whatsappQueryTranslate.ts";
import { extractDocumentText } from "../_shared/whatsappDocumentText.ts";
import { extractPdfText } from "../_shared/whatsappPdfText.ts";
import { readOfficeLocally } from "../_shared/whatsappOffice.ts";
import {
  audiobookLocally, collectMontageJob, convertMediaLocally, montageLocally, naturalVoiceReady, overpassViaProcessor, processorAvailable, reverseViaProcessor,
  examplesViaProcessor, videoSheetLocally,
} from "../_shared/whatsappProcessor.ts";
import { describeClips, picturePorts } from "../_shared/whatsappMontageDescribe.ts";
import { runMontageTrialTurn } from "../_shared/whatsappMontageTrial.ts";
import { installChatAttemptRecording } from "../_shared/chatRecorder.ts";

// Record each chat/vision provider attempt in the registry (Phase 2K-4). Recording only.
installChatAttemptRecording();

// The Supabase edge runtime keeps a promise alive past the response. Declared
// rather than imported because it is a global the runtime provides and the
// type checker has never heard of — `voice-studio` declares the same one, for
// the same reason.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
import { noticeReasonFor, voiceToText } from "../_shared/whatsappVoiceTurn.ts";
import { chainProvider, councilMembers } from "../_shared/whatsappAskProvider.ts";
import { exampleRequest, examplesDirective, translationLanguage } from "../_shared/whatsappExamples.ts";
import { matchPhrases, phraseCategory, phraseDirective } from "../_shared/whatsappPhrases.ts";
import { COUNCIL_ASK_TIMEOUT_MS, councilProvider, isHardQuestion } from "../_shared/whatsappCouncil.ts";
import { withTranslations } from "../_shared/whatsappNewsTranslate.ts";
import { translateLocally } from "../_shared/whatsappLocalTranslate.ts";
import { summarizeLocally } from "../_shared/whatsappLocalSummarize.ts";
import { withLocalChat } from "../_shared/whatsappLocalChat.ts";
import { guessIntent, looksLikeARequest } from "../_shared/whatsappIntent.ts";
import {
  AI_CONVERSATION,
  AI_MENU,
  AI_NEW_CONVERSATION,
  AI_PROCESSING,
  AI_TEXT_INPUT,
  AI_VOICE_INPUT,
  assistantLimits,
  assistantOwnsInput,
  assistantSays,
  checkQuestion,
  shouldAnnounceWork,
  splitAnswer,
} from "../_shared/whatsappAssistant.ts";
import {
  currentNodeId,
  enter,
  readSession,
  releaseFloor,
  sessionColumns,
  sessionTimeoutMs,
  withPending,
  type Json,
} from "../_shared/whatsappSession.ts";
import {
  asksForMenu,
  awaitingImageNotice,
  parseVisionMode,
  translateTextPrompt,
  visionSystemPrompt,
  VISION_MODE_TTL_MS,
  type VisionMode,
} from "../_shared/whatsappVisionModes.ts";
import { readTextLocally } from "../_shared/whatsappLocalOcr.ts";
import { describeLocally, localDescribeEnabled } from "../_shared/whatsappLocalDescribe.ts";
import { imageHash, isCacheableDescription, readCachedDescription, storeDescription } from "../_shared/whatsappImageCache.ts";
import {
  barcodeGroundTruth,
  productCodes,
  qrCodeNotice,
  scanBarcodes,
  textPayloads,
} from "../_shared/whatsappBarcode.ts";
import { corruptOfficeNotice, emptyOfficeNotice, officeKind } from "../_shared/whatsappOffice.ts";
import {
  CLASSIFY_INSTRUCTION,
  CLASSIFY_SCHEMA,
  assistantIsSilenced,
  isTechnicalEscalation,
  personOwnsConversation,
  fallbackBriefing,
  HANDOFF_INSTRUCTION,
  isCategory,
  quickCategory,
  shouldEscalate,
  type Category,
  type EscalationReason,
} from "../_shared/whatsappTriage.ts";
import {
  availableFeatures,
  catalogDirective,
  HANDLER_AUTHORITY_DIRECTIVE,
  knowledgeDirective,
  type MatchRow,
  contextualQuery,
  retrieveKnowledge,
} from "../_shared/whatsappKnowledge.ts";
import {
  formatAmbiguityPrompt,
  formatOwnerHelp,
  formatPendingList,
  isOwner,
  ownerCommandBody,
  parseOwnerCommand,
  type PendingApproval,
} from "../_shared/ownerControl.ts";
import {
  formatWhichProposal,
  isBareContentReply,
  parseBareDecision,
  parseContentCommand,
} from "../_shared/ownerContent.ts";
import {
  type ContentCommandContext,
  decidableProposals,
  decideProposal,
  findProposal,
  runContentCommand,
} from "../_shared/ownerContentActions.ts";
import { installUsageMetering } from "../_shared/usageMeter.ts";

/** The media processor, when one is configured: it converts a type Meta refuses, or a file over its limit, into one Meta takes. */
const externalConvert = () => processorAvailable() ? (bytes: Uint8Array, query: string) => convertMediaLocally({ bytes, query }) : undefined;

installUsageMetering("whatsapp-webhook");

/** How much prior conversation the model sees. Enough for context, bounded. */
const HISTORY_LIMIT = 12;

/** Classification is a routing label, so it runs on the smallest model. */
const CLASSIFY_TARGETS = [
  { provider: "groq" as const, model: "openai/gpt-oss-20b" },
  { provider: "openai" as const, model: "gpt-4o-mini" },
];

/**
 * Summaries are bulk text work with no user waiting on the wording, so they go
 * to the cheapest capable provider rather than the one answering the customer.
 */
const SUMMARY_TARGETS = [
  { provider: "groq" as const, model: "openai/gpt-oss-120b" },
  { provider: "openai" as const, model: "gpt-4o-mini" },
];

/** Owner commands are cheap but not free; this bounds a compromised handset. */
const OWNER_COMMAND_LIMIT_PER_HOUR = 120;

/** How long a batch of montage files must be quiet before it is answered. */
const MONTAGE_SETTLE_MS = 5_000;

// ── The owner's ISP desk ───────────────────────────────────────────────
//
// `/isp` → actions → username | name → the identifier → Confirm | Reject. The
// one waiting step lives in `whatsapp_isp_pending`; the pure machine is in
// `_shared/whatsappIspOwner.ts`. Only the owner's number reaches this. The
// identifier the owner types is never written to a log line or an audit row.
async function handleIspOwner(
  db: ReturnType<typeof service>,
  input: IspInput,
  to: { token?: string; phoneNumberId?: string; to: string },
  who: { key: string; staff: boolean } = { key: "owner", staff: false },
): Promise<boolean> {
  const { data } = await db
    .from("whatsapp_isp_pending")
    .select("action, kind, stage, value, nonce, lang, extra, expires_at")
    .eq("key", who.key)
    .maybeSingle();
  const row = data as (IspPending & { expires_at: string }) | null;
  const expired = !!row && new Date(row.expires_at).getTime() <= Date.now();
  const pending: IspPending | null =
    row && !expired
      ? { action: row.action, kind: row.kind, stage: row.stage, value: row.value, nonce: row.nonce, lang: row.lang, extra: row.extra }
      : null;

  // Ordinary text with nothing waiting is an ordinary message, not ours.
  // A late password is still ours: passed on, it would be answered and stored like any message.
  if (input.type === "text" && !pending && !(row && ispAwaitsPassword(row))) return false;

  // A full name does what a username does: looked up, then the same move. Staff name the exact username.
  if (!who.staff && input.type === "text" && pending) {
    const named = await ispNamedMove(pending, input.text, (query) => ispExecutor(pending.lang)({ action: "find", kind: "name", value: query }));
    if (named && "message" in named) {
      await ispSay(to, named.message);
      return true;
    }
    if (named) input = named.input;
  }

  const nonce = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const step = (who.staff ? ispStaffStep : ispStep)(pending, input, nonce, expired);

  if (step.pending) {
    const { error: kept } = await db.from("whatsapp_isp_pending").upsert({
      key: who.key,
      action: step.pending.action,
      kind: step.pending.kind,
      stage: step.pending.stage,
      value: step.pending.value,
      nonce: step.pending.nonce,
      lang: step.pending.lang,
      extra: step.pending.extra ?? null,
      expires_at: new Date(Date.now() + ISP_PENDING_MINUTES * 60_000).toISOString(),
    });
    // A step that was not kept must not ask for anything: the answer would not be ours.
    if (kept) {
      if (to.token && to.phoneNumberId) {
        await sendWhatsAppText({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to, body: "ما قدرت أحفظ الخطوة. جرّب /isp بعد شوي." });
      }
      return true;
    }
  } else {
    await db.from("whatsapp_isp_pending").delete().eq("key", who.key);
  }

  const canSend = !!to.token && !!to.phoneNumberId;
  if (step.reply && canSend) {
    if (typeof step.reply === "string") {
      await sendWhatsAppText({ phoneNumberId: to.phoneNumberId!, token: to.token!, to: to.to, body: step.reply });
    } else {
      await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, step.reply);
    }
  }

  // Staff read. The wrapper already refuses the rest; this is the second lock on the same door.
  if (step.run && who.staff && !(ISP_STAFF_ACTIONS as readonly string[]).includes(step.run.action)) return true;
  if (step.run) {
    const lang = step.lang ?? pending?.lang ?? "ar";
    const dest = { phoneNumberId: to.phoneNumberId, token: to.token, to: to.to };
    // A message for the owner to send from their own number: written here, never sent from here.
    if (step.run.action === "remind") {
      const ready = await ispNoticeDesk(db, who.key, step.run.value, "reminder", lang, step.run.text, dest);
      if (ready) await ispRecentRemember(db, step.run.value);
      await db.from("audit_logs").insert({
        action: "owner_isp_action",
        entity_type: "owner_command",
        entity_id: null,
        metadata: { action: "remind", kind: "username", ok: ready, reason: null },
      });
      return true;
    }
    // The reminders are this side's: PI only says who is due.
    const reminding = step.run.action === "reminders" || step.run.action === "remindon" || step.run.action === "remindoff";
    // The last customers worked on are this side's too: a short list of usernames, kept for the owner only.
    const recalling = step.run.action === "recent" && !who.staff;
    const result: IspResult & { enabled?: boolean } = recalling
      ? ispRecentResult(await ispRecentRead(db), lang)
      : reminding
        ? await ispReminderDesk(db, step.run.action, step.run.value, lang)
        : await ispExecutor(lang, { hideMoney: who.staff }, !who.staff && ["expiring", "lapsed", "category"].includes(step.run.action) ? await ispNoticedRecently(db) : undefined)(step.run);
    if (!who.staff && !("reason" in result) && step.run.kind === "username" && !step.run.quote && !step.run.speeds) {
      await ispRecentRemember(db, step.run.value);
    }
    await db.from("audit_logs").insert({
      action: who.staff ? "staff_isp_action" : "owner_isp_action",
      entity_type: "owner_command",
      entity_id: null,
      metadata: { action: step.run.action, kind: step.run.kind, ok: !("reason" in result), reason: "reason" in result ? result.reason : null },
    });
    if (step.run.action === "category" && !("reason" in result) && result.listed) {
      if (canSend) await sendTappable(dest, ispCategoryMessage(result.listed, lang));
      return true;
    }
    if (step.run.action === "reminders" && !("reason" in result) && result.detail) {
      if (canSend) await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, ispReminderMessage(result.detail, result.enabled === true, lang));
      return true;
    }
    // Plans to choose from: the step keeps waiting for the choice.
    if (step.pending && !("reason" in result) && result.speeds) {
      if (canSend) await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, ispSpeedsMessage(step.pending, result.speeds, step.run.page));
      return true;
    }
    // A price asked for ahead of a confirm: show it with the buttons, or drop the step.
    if (step.run.quote && step.pending) {
      if (!("reason" in result)) {
        if (canSend) await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, ispConfirmMessage(step.pending, result.detail));
        return true;
      }
      await db.from("whatsapp_isp_pending").delete().eq("key", who.key).eq("nonce", step.pending.nonce);
    }
    if (canSend) {
      const text = ispResultText(step.run, result, lang);
      const done = !("reason" in result);
      const follow = done ? ispFollowUp(step.run, text, lang, who.staff) : null;
      if (follow?.inline) {
        await sendTappable(dest, follow.message);
      } else {
        await sendWhatsAppText({ phoneNumberId: to.phoneNumberId!, token: to.token!, to: to.to, body: text });
        if (follow) await sendTappable(dest, follow.message);
      }
      // Those who expire soon can be tapped, to renew or to do anything else for them.
      const pickable = ["expiring", "lapsed", "find", "recent"].includes(step.run.action);
      const picker = done && pickable && "customers" in result && result.customers ? ispExpiringPicker(result.customers, lang) : null;
      if (picker) await sendTappable(dest, picker);
      // The summary goes on: each of its groups can be opened and worked on.
      if (done && !who.staff && step.run.action === "summary" && "counts" in result && result.counts) {
        await sendTappable(dest, ispCategoriesMessage(result.counts, lang));
      }
      // A renewal that went through: the customer's good news, ready to send.
      if (done && !who.staff && step.run.action === "renew" && !step.run.quote && !step.run.speeds) {
        await ispNoticeDesk(db, who.key, step.run.value, "renewed", lang, undefined, dest);
      }
    }
  }
  return true;
}

/**
 * `/isp ping name` and the rest: turned into the taps the menus send, so every
 * confirm and every staff refusal is the same as by tapping.
 */
async function ispShortcut(
  db: ReturnType<typeof service>,
  typed: IspTyped,
  to: { token?: string; phoneNumberId?: string; to: string },
  who: { key: string; staff: boolean },
): Promise<void> {
  const find = (query: string) => ispExecutor(typed.lang)({ action: "find", kind: "name", value: query });
  const move = await ispTypedMove(typed, { find: who.staff ? undefined : find });
  if ("input" in move) {
    await handleIspOwner(db, move.input, to, who);
    return;
  }
  await ispSay(to, move.message);
}

async function ispSay(to: { token?: string; phoneNumberId?: string; to: string }, message: Tappable | string): Promise<void> {
  if (!to.token || !to.phoneNumberId) return;
  if (typeof message === "string") {
    await sendWhatsAppText({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to, body: message });
  } else {
    await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, message);
  }
}

/**
 * The wa.me message for one customer. A reminder says where to pay: with no
 * number saved yet it is asked for once, and the step waits for it. True when
 * the link reached the owner's chat. Owner only; numbers are never logged.
 */
async function ispNoticeDesk(
  db: ReturnType<typeof service>,
  key: string,
  username: string,
  kind: IspNoticeKind,
  lang: IspLang,
  typedPayNumber: string | undefined,
  to: { token?: string; phoneNumberId?: string; to: string },
): Promise<boolean> {
  if (!to.token || !to.phoneNumberId) return false;
  const say = (body: string) => sendWhatsAppText({ phoneNumberId: to.phoneNumberId!, token: to.token!, to: to.to, body });
  if (typedPayNumber) await ispSavePayNumber(db, typedPayNumber);
  const saved = await ispReminderStore(db).settings();
  const payNumber = typedPayNumber ?? saved.payNumber;
  const outcome = await ispOwnerNotice({ username, kind, lang, payNumber, cashNumber: saved.cashNumber }, () => ispDue());
  if (outcome.type === "say") {
    await say(outcome.text);
    return false;
  }
  if (outcome.type === "pay_number") {
    const { error } = await db.from("whatsapp_isp_pending").upsert({
      key,
      action: "remind",
      kind: "username",
      stage: "await_value",
      value: username,
      nonce: crypto.randomUUID().replace(/-/g, "").slice(0, 12),
      lang,
      extra: null,
      expires_at: new Date(Date.now() + ISP_PENDING_MINUTES * 60_000).toISOString(),
    });
    const ask = lang === "ar" ? "أول مرة بس: أرسل رقم Whish اللي بدك ينكتب برسائل التذكير." : "Just once: send the Whish number to write in the reminders.";
    await say(error ? (lang === "ar" ? "ما قدرت أحفظ الخطوة. جرّب بعد شوي." : "I could not keep the step. Try again shortly.") : ask);
    return false;
  }
  await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, outcome.message);
  if (kind === "reminder") await ispNoticeRemember(db, username, outcome.expires);
  return true;
}

/** Who may read on the desk. Only the owner's number reaches this. Numbers are never logged. */
async function ispStaffAdmin(
  db: ReturnType<typeof service>,
  command: IspStaffCommand,
  owner: string | null,
  to: { token?: string; phoneNumberId?: string; to: string },
): Promise<void> {
  // Looking at the staff menu changes nothing and names nobody.
  if (command.op === "view") {
    if (to.token && to.phoneNumberId) await sendTappable({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to }, ispStaffPreview(command.lang));
    return;
  }
  const read = async (): Promise<string[] | null> => {
    const { data, error } = await db.from("isp_desk_staff").select("phone").order("added_at");
    return error ? null : (data ?? []).map((row) => String(row.phone));
  };
  let outcome: Parameters<typeof ispStaffAnswer>[1] = "listed";
  let phones = (await read()) ?? [];
  let stored: string | null = null;
  if (command.op !== "list") {
    stored = ispStaffNumber(command.number);
    if (!stored) outcome = "invalid";
    else if (isOwner(stored, owner)) outcome = "owner";
    else if (command.op === "add") {
      if (phones.includes(stored)) outcome = "already";
      else if (phones.length >= ISP_STAFF_MAX) outcome = "full";
      else {
        const { error } = await db.from("isp_desk_staff").insert({ phone: stored });
        outcome = error ? "failed" : "added";
        if (!error) phones = [...phones, stored];
      }
    } else if (!phones.includes(stored)) outcome = "missing";
    else {
      const { error } = await db.from("isp_desk_staff").delete().eq("phone", stored);
      outcome = error ? "failed" : "removed";
      if (!error) {
        phones = phones.filter((phone) => phone !== stored);
        await db.from("whatsapp_isp_pending").delete().eq("key", ispStaffKey(stored));
      }
    }
  }
  await db.from("audit_logs").insert({
    action: "owner_isp_staff",
    entity_type: "owner_command",
    entity_id: null,
    metadata: { op: command.op, outcome, count: phones.length },
  });
  if (to.token && to.phoneNumberId) {
    await sendWhatsAppText({ phoneNumberId: to.phoneNumberId, token: to.token, to: to.to, body: ispStaffAnswer(command, outcome, phones, stored) });
  }
}

/** The owner's last customers. Usernames only; a failure is a short list, never a failed step. */
async function ispRecentRead(db: ReturnType<typeof service>): Promise<string[]> {
  const { data } = await db.from("isp_desk_recent").select("usernames").eq("key", "owner").maybeSingle();
  const list = (data as { usernames?: unknown } | null)?.usernames;
  return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string").slice(0, ISP_RECENT_MAX) : [];
}

async function ispRecentRemember(db: ReturnType<typeof service>, username: string): Promise<void> {
  try {
    const next = ispRecentNext(await ispRecentRead(db), username);
    await db.from("isp_desk_recent").upsert({ key: "owner", usernames: next, updated_at: new Date().toISOString() });
  } catch {
    // Remembering is a nicety.
  }
}

/** The sender's number when it is on the staff list, else null. A primary-key read. */
async function ispStaffNumberOf(db: ReturnType<typeof service>, from: string): Promise<string | null> {
  const digits = ispSenderDigits(from);
  if (digits.length < 8 || digits.length > 15) return null;
  const { data } = await db.from("isp_desk_staff").select("phone").eq("phone", digits).maybeSingle();
  return data ? digits : null;
}

async function ispReminderDesk(
  db: ReturnType<typeof service>,
  action: string,
  value: string,
  lang: "ar" | "en",
): Promise<IspResult & { enabled?: boolean }> {
  const store = ispReminderStore(db);
  if (action === "reminders") return { ok: true, ...(await ispReminderStatus(lang, store, ispDue)) };
  const saved = action === "remindon" ? await store.setEnabled(true, value) : await store.setEnabled(false);
  return saved ? { ok: true } : { ok: false, reason: "failed" };
}

/** Read the configured owner number. Never hard-coded, never in the client. */
async function ownerPhone(db: ReturnType<typeof service>): Promise<string | null> {
  const { data } = await db
    .from("site_settings")
    .select("value")
    .eq("key", "owner_contact")
    .maybeSingle();
  const value = (data?.value ?? {}) as { whatsapp_number?: string | null };
  return value.whatsapp_number ?? null;
}

/** The flag list, and whether it is actually known. */
interface FeatureConfig {
  disabled: string[];
  /**
   * False when the settings row could not be read at all.
   *
   * The distinction is the whole point. A row that says nothing is switched off
   * and a query that failed look identical if both produce an empty list, and
   * they mean opposite things: the first is a verified "everything is on", the
   * second is "I do not know". Carrying the difference is what lets the engine
   * fail closed on the second without punishing the first.
   */
  verified: boolean;
}

/**
 * Features switched off in production, read from the table Visionex already
 * keeps its configuration in.
 *
 *   key:   whatsapp_features
 *   value: { "disabled": ["news", "services.bazaar"] }
 *
 * Read once per delivery, next to the owner's number, and never cached across
 * deliveries: the point of a flag is that it takes effect on the next message.
 *
 * ── A missing row and a failed read are not the same thing ──────────────────
 *
 * A missing row is a real answer — nothing is switched off — and is verified.
 * A failed read is not an answer at all, and used to be treated as one: the
 * catch returned an empty list, and an empty list means "everything is on". So
 * the one moment a flag most needs to hold — a provider melting down at three
 * in the morning, which is also when a database is least likely to answer — was
 * the exact moment every flag silently lifted.
 *
 * Now a failed read is reported as unverified, and the engine refuses every
 * feature until it can be established. Navigation, help, the way back and the
 * assistant's own refusals all keep working, so nobody is stranded; what stops
 * is executing a feature nobody can currently vouch for.
 */
async function readFeatureConfig(db: ReturnType<typeof service>): Promise<FeatureConfig> {
  const { data, error } = await db
    .from("site_settings")
    .select("value")
    .eq("key", "whatsapp_features")
    .maybeSingle();
  if (error) {
    // A normalised code, never the driver's message: a PostgREST error quotes
    // the failing statement, and this repository is public.
    console.error("[whatsapp] could not read feature flags:", describeError(error));
    return { disabled: [], verified: false };
  }
  return { disabled: parseDisabledFeatures(data?.value), verified: true };
}

/**
 * Handle a message from the configured owner.
 *
 * Reached only after the sender has been positively identified as the owner.
 * Returns the reply to send back, or null when the message was not a command
 * and should fall through to ordinary handling.
 *
 * A command is a message that starts with `/`. Everything else the owner sends
 * is an ordinary message and gets the ordinary answer, so the number that runs
 * the service is also the number that can test it.
 */
/**
 * Decide the content proposal the owner means, when they named no reference.
 *
 * Null means "I could not tell", and the caller carries on as though this had
 * never been asked — which is what keeps an ordinary «نعم» in an ordinary
 * conversation an ordinary «نعم». Two proposals waiting is also "I could not
 * tell": it asks which, rather than deciding the newer one and telling the
 * owner afterwards.
 */
async function decideWaitingProposal(
  db: ReturnType<typeof service>,
  from: string,
  approve: boolean,
  note: string | null,
  context: ContentCommandContext,
): Promise<string | null> {
  const waiting = await decidableProposals(db);
  if (waiting.length === 0) return null;
  // The owner has spoken, so the daily run may send whole proposals again.
  await db.from("whatsapp_conversations").update({ last_message_at: new Date().toISOString() }).eq("wa_phone", from);
  if (waiting.length > 1) return formatWhichProposal(waiting, approve);
  return await decideProposal(db, waiting[0].proposal_ref, approve, note, context);
}

async function handleOwnerCommand(
  db: ReturnType<typeof service>,
  from: string,
  rawText: string,
  context: ContentCommandContext = {},
): Promise<string | null> {
  // The content template asks the owner to reply «محتوى»; that word alone is
  // the list, so the owner never has to know about the slash to answer it.
  const text = isBareContentReply(rawText) ? "/content" : rawText;
  const command = parseOwnerCommand(text);

  // ── Answering a proposal the way anybody answers a message ──────────────
  //
  // The proposal ends with `/approve AB2CD`, and the owner replied «وافقت
  // عليه» — which is what a person does. Without the slash that was not a
  // command at all, so it went to the customer assistant, which discussed the
  // idea pleasantly and moved nothing. A short message that says only yes or
  // no, while exactly one proposal is undecided, is an answer to that
  // proposal. Everything else still needs the slash, and this resolves against
  // content proposals only — a customer escalation is still decided by its
  // reference, because there the wrong guess reaches a stranger.
  const bare = parseBareDecision(rawText);
  if (bare) {
    const decided = await decideWaitingProposal(db, from, bare.approve, bare.note, context);
    if (decided) return decided;
  }

  // No prefix, no command. The owner is a customer here, which is the only way
  // they can see what a customer sees.
  if (ownerCommandBody(text) === null) return null;

  // Subscription orders: listed, approved or rejected by the order's own
  // reference. Read before the help fallback below, which would otherwise answer
  // "/orders" with the list of commands. Never reached by a bare yes or no.
  const orderCommand = parseOrderCommand(ownerCommandBody(text) ?? "");
  if (orderCommand) {
    await db.from("audit_logs").insert({
      action: `owner_command_order_${orderCommand.kind}`,
      entity_type: "owner_command",
      entity_id: null,
      metadata: orderCommand.kind === "decide"
        ? { kind: orderCommand.approve ? "approve" : "reject", reference: orderCommand.reference }
        : { kind: "list" },
    });
    return orderCommand.kind === "list"
      ? formatOrderList(await listPendingOrders(db))
      : await decideOrder(db, orderCommand, (reference) => {
        // The buyer hears about it after the owner has their answer.
        const work = notifyBuyerByReference(db, { token: context.whatsapp?.token, phoneNumberId: context.whatsapp?.phoneNumberId }, reference);
        if (context.background) context.background(work); else void work;
      });
  }

  // Social media content: listed, shown, edited, redone, scheduled and
  // proposed from here. Read before the help fallback below, which would
  // otherwise answer "/content" with the list of commands. Decisions still go
  // through decide_content_proposal, which moves a proposal and its approval
  // together.
  const contentCommand = parseContentCommand(ownerCommandBody(text) ?? "");
  const contentProposal = !contentCommand && command.reference &&
      (command.kind === "approve" || command.kind === "reject")
    ? await findProposal(db, command.reference)
    : null;
  // A slash is always a command attempt, so a mistyped one is answered with the
  // list rather than handed to the assistant, which would treat it as a question.
  if (command.kind === "help" || (command.kind === "unknown" && !command.reference && !contentCommand)) {
    return formatOwnerHelp();
  }

  // `/help` needs nothing — not a lookup, not a rate-limit slot, not an audit
  // row — which is already handled above: the check a few lines up returns on
  // `command.kind === "help"` before any of that runs.

  // Content approvals are left out of this generic list on purpose: deciding
  // one through decide_owner_approval would move the approval without its
  // proposal. They are decided above, by proposal reference, through
  // decide_content_proposal, which moves both.
  //
  // Read *before* the rate limit and the audit row rather than after, which is
  // what the gate below needs — see it for why.
  const { data: pendingRows } = await db
    .from("owner_approvals")
    .select("reference, action_type, title, summary, escalation_id")
    .eq("state", "WAITING_FOR_APPROVAL")
    .neq("action_type", "content_publish")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(20);
  const pending = (pendingRows ?? []) as Array<PendingApproval & { escalation_id: string | null }>;

  // ── The owner is allowed to talk ────────────────────────────────────────
  //
  // "ok", "no", «تم», «لا», "details" are among the most common things anybody
  // says, and the owner is a person who also has ordinary conversations with
  // their own assistant. Every one of those used to be parsed as a command:
  // audit row written, rate-limit slot spent, and the reply "Nothing is waiting
  // for a decision right now." in the middle of a conversation about something
  // else entirely.
  //
  // The slash is what settles it, and it is settled above: an unprefixed
  // message has already returned null or decided the one proposal waiting for
  // an answer. Everything from here down started with a slash and gets a real
  // reply — including `/approve` on a day when nothing is pending, which used
  // to be handed to the assistant as though the owner had asked it a question.

  // Rate limit: an owner handset that has been taken over should not be able
  // to churn through every pending decision unchecked.
  const { count } = await db
    .from("audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("entity_type", "owner_command")
    .gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
  if ((count ?? 0) >= OWNER_COMMAND_LIMIT_PER_HOUR) {
    console.error("[whatsapp] owner command rate limit reached");
    return "Too many commands in the last hour. Try again shortly.";
  }

  await db.from("audit_logs").insert({
    action: `owner_command_${contentCommand ? `content_${contentCommand.kind}` : command.kind}`,
    entity_type: "owner_command",
    entity_id: null,
    metadata: { kind: contentCommand?.kind ?? command.kind, reference: command.reference, choice: command.choice },
  });

  // The owner's own messages keep the 24-hour window measurable, so the daily
  // proposals know whether they may be sent whole.
  await db.from("whatsapp_conversations").update({ last_message_at: new Date().toISOString() }).eq("wa_phone", from);

  if (contentCommand) return await runContentCommand(db, contentCommand, new Date(), context);
  if (contentProposal) {
    return await decideProposal(db, contentProposal.proposal_ref, command.kind === "approve", command.note, context);
  }

  if (command.kind === "list_pending") return formatPendingList(pending);

  // `/approve` with no reference, while no customer decision is outstanding:
  // the proposal waiting is the one they mean. Same rule as the bare «موافق»
  // above — one waiting proposal decides, two ask which.
  if (
    (command.kind === "approve" || command.kind === "reject") &&
    !command.reference && pending.length === 0
  ) {
    const decided = await decideWaitingProposal(db, from, command.kind === "approve", command.note, context);
    if (decided) return decided;
  }

  // A bare number carries no reference. It is only safe when exactly one
  // decision is outstanding; otherwise we ask rather than guess, because
  // guessing would apply a decision to the wrong customer's case.
  const target = command.reference
    ? pending.find((item) => item.reference === command.reference) ?? null
    : pending.length === 1
      ? pending[0]
      : null;

  if (!target && command.reference) {
    return `No pending decision with reference ${command.reference}. It may have been answered already or expired.`;
  }
  if (!target && pending.length > 1) return formatAmbiguityPrompt(pending);
  if (!target) return "Nothing is waiting for a decision right now.";

  if (command.kind === "approve" || command.kind === "reject") {
    const { data, error } = await db.rpc("decide_owner_approval", {
      _reference: target.reference,
      _approve: command.kind === "approve",
      _via: "whatsapp",
      _identifier: from,
      _note: command.note,
    });
    if (error) {
      console.error("[whatsapp] decide_owner_approval failed:", describeError(error));
      return "That decision could not be recorded. Please try again.";
    }
    const result = data as { ok?: boolean; error?: string };
    if (!result?.ok) {
      // Single-use by construction: a redelivered reply lands here.
      return `Reference ${target.reference} is no longer awaiting a decision.`;
    }

    if (target.escalation_id) {
      await db
        .from("support_escalations")
        .update({ state: command.kind === "approve" ? "OWNER_APPROVED" : "OWNER_REJECTED" })
        .eq("id", target.escalation_id);
    }
    return `${command.kind === "approve" ? "Approved" : "Rejected"} — ${target.reference}.`;
  }

  if (command.kind === "take_over" || command.kind === "return_to_ai") {
    const toHuman = command.kind === "take_over";
    if (target.escalation_id) {
      const { data: escalation } = await db
        .from("support_escalations")
        .select("customer_ref, channel")
        .eq("id", target.escalation_id)
        .maybeSingle();

      if (escalation?.channel === "whatsapp" && escalation.customer_ref) {
        await db
          .from("whatsapp_conversations")
          .update({
            control: toHuman ? "human" : "ai",
            control_changed_at: new Date().toISOString(),
            control_changed_by: "owner",
          })
          .eq("wa_phone", escalation.customer_ref);
      }

      await db
        .from("support_escalations")
        .update({ state: toHuman ? "OWNER_RESPONDED" : "RETURNED_TO_AI" })
        .eq("id", target.escalation_id);
    }

    await db.from("ai_feedback_events").insert({
      event_type: toHuman ? "owner_correction" : "action_succeeded",
      channel: "whatsapp",
      subject_type: "escalation",
      subject_id: target.escalation_id,
      summary: toHuman ? "Owner took over the conversation" : "Owner returned the conversation to the AI",
      detail: { reference: target.reference },
    });

    return toHuman
      ? `You now own this conversation (${target.reference}). The assistant will stay quiet until you return it.`
      : `Returned to the assistant (${target.reference}).`;
  }

  if (command.kind === "more_info") {
    return [
      `*${target.title}*  [${target.reference}]`,
      target.summary ?? "No further detail was recorded.",
    ].join("\n\n");
  }

  // A reference with no verb: the owner named a decision but not what to do
  // with it. The list is the answer, not silence.
  return formatOwnerHelp();
}

/**
 * The engine's view of a message kind.
 *
 * A sticker is an image with feelings; everything else maps across unchanged.
 * The engine never sees a Meta payload — this is the only place the two
 * vocabularies meet.
 */
function engineMessageKind(incoming: IncomingMessage): EngineMessage["kind"] {
  if (incoming.selection) return "interactive";
  if (incoming.location) return "location";
  if (incoming.media) return incoming.media.kind === "sticker" ? "image" : incoming.media.kind;
  if (incoming.text) return "text";
  return "unknown";
}

/**
 * What this deployment can actually do, read from the environment once.
 *
 * A feature declares what it needs; this says what is there. The two meet in
 * the engine, so a missing key becomes "that isn't available right now" in the
 * sender's language instead of a feature that accepts a tap and fails later.
 * Location and the bazaar need no key at all — one is a keyless map service,
 * the other is this project's own database.
 */
function availableCapabilities(): Capability[] {
  const has = (name: string) => !!Deno.env.get(name);
  const available: Capability[] = ["location", "bazaar"];
  if (has("OPENAI_API_KEY") || has("GROQ_API_KEY")) {
    available.push("ai", "speech_to_text");
  }
  if (has("OPENAI_API_KEY")) available.push("vision", "text_to_speech");
  return available;
}

/**
 * How much text a message carried, without carrying any of it.
 *
 * A length separates an empty transcription from a real one, a one-word reply
 * from a paragraph, and tells a reader of the log nothing whatsoever about what
 * was said. This repository is public.
 */
function questionTextLength(incoming: IncomingMessage): number {
  return (incoming.text ?? "").length;
}

function service() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

/**
 * The Business Account id this instance has already remembered, so it is
 * written once rather than on every delivery.
 */
let rememberedBusinessAccount: string | null = null;

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // ── Meta's verification handshake ──────────────────────────────────────
  // Called once when the webhook URL is saved in the Meta console.
  if (req.method === "GET") {
    const verifyToken = Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    if (verifyToken && mode === "subscribe" && token === verifyToken && challenge) {
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    await recordSecurityEvent(service(), req, "webhook.verify_failed", "whatsapp-webhook");
    return new Response("Forbidden", { status: 403 });
  }

  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  // ── The queue's bell ───────────────────────────────────────────────────
  // Not a delivery: no body is read and nothing is routed. It takes the next
  // queued job and nothing else (`_shared/whatsappQueueBell.ts`).
  const bell = req.headers.get(QUEUE_KEY_HEADER);
  if (bell !== null) {
    if (!await isQueueKey(bell, Deno.env.get("MEDIA_PROCESSOR_TOKEN"))) {
      await recordSecurityEvent(service(), req, "webhook.queue_key_failed", "whatsapp-webhook");
      return new Response("Forbidden", { status: 403 });
    }
    const run = newCorrelationId();
    EdgeRuntime.waitUntil(runQueuedMediaJob({
      db: service(),
      correlationId: run,
      log: createTelemetry({ correlation: run, kind: "queue" }),
      here: null,
    }));
    return new Response("OK", { status: 202 });
  }

  // Read the raw body: Meta signs the exact bytes it sent, so re-serialising
  // the parsed object would produce a signature that never matches.
  const rawBody = await req.text();

  const appSecret = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!appSecret) {
    console.error("[whatsapp] WHATSAPP_APP_SECRET is not configured — refusing the delivery.");
    return new Response("Not configured", { status: 503 });
  }

  const signed = await verifySignature(rawBody, req.headers.get("x-hub-signature-256"), appSecret);
  if (!signed) {
    console.error("[whatsapp] signature verification failed.");
    await recordSecurityEvent(service(), req, "webhook.signature_failed", "whatsapp-webhook");
    return new Response("Forbidden", { status: 403 });
  }

  // Meta retries anything that is not a prompt 200, so acknowledge first and
  // let a processing failure surface in the logs rather than as a retry storm.
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("OK", { status: 200 });
  }

  const messages = extractMessages(payload);
  if (messages.length === 0) {
    // Status callbacks (delivered/read) land here and are not errors.
    return new Response("OK", { status: 200 });
  }

  const token = Deno.env.get("WHATSAPP_TOKEN");
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!token || !phoneNumberId) {
    console.error("[whatsapp] sending credentials missing — message logged, no reply sent.");
  }

  const db = service();

  // Meta's id for the Visionex WhatsApp Business Account rides on every signed
  // delivery, and the send token has no permission to look it up. The template
  // workflow needs it to submit the plan-reminder template, so it is remembered
  // the first time an instance sees it. Visionex's id, never a sender's; failing
  // to store it costs this delivery nothing.
  const businessAccount = businessAccountIdOf(payload);
  if (businessAccount && businessAccount !== rememberedBusinessAccount) {
    const { error: accountError } = await db
      .from("site_settings")
      .upsert({ key: BUSINESS_ACCOUNT_SETTING, value: businessAccount }, { onConflict: "key" });
    if (accountError) console.error("[whatsapp] business account not remembered:", describeError(accountError));
    else rememberedBusinessAccount = businessAccount;
  }
  /**
   * Where a voice note that has already been synthesised is remembered.
   *
   * Built from the client that is already here rather than opening a second
   * connection, and handed to `speakReply` rather than reached for by it — so
   * the whole policy stays testable without a Postgres. Every failure inside it
   * is a cache miss, which is the behaviour that existed before it.
   */
  // The cast is the recursion depth, not the shape: `db`'s methods already
  // satisfy `speechCacheStore`'s narrow interface (proved by the identical,
  // now-fixed `PromiseLike` mismatch `maySeeSection`/`EntitlementDb` had for
  // the same reason). What TypeScript cannot do is finish *structurally
  // comparing* the real client's postgrest-js builder generics against a
  // hand-written object type without exceeding its instantiation-depth limit
  // — a known compiler limitation against Supabase's generated builder
  // chains, independent of whether the comparison would succeed.
  const speechCache = speechCacheStore(db as unknown as Parameters<typeof speechCacheStore>[0]);

  /**
   * Ask the Commerce Agent what the catalogue has.
   *
   * Returns the offers, or `null` when the agent could not be reached — which
   * is a different sentence from "there is nothing", and the two must not be
   * told to somebody as though they were the same.
   *
   * The query is the terms `searchTerms` already extracted: stripped of
   * everything that is not a letter, a digit or a space, so nothing a sender
   * types can reach the agent as syntax.
   *
   * Nothing about the sender is passed. The agent records `channel` and the
   * query on `sourcing_requests`, and there is no user to attribute a WhatsApp
   * message to — the number is not an account.
   */
  const sourceFromCatalogue = async (query: string) => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || trimmed.length > 500) return [];
    try {
      const response = await handleSourceProducts(
        new Request("https://visionex.internal/source_products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: trimmed, channel: "whatsapp" }),
        }),
      );
      if (!response.ok) {
        // A status, never the body: an agent's error text can echo the query.
        console.error("[whatsapp] catalogue sourcing refused:", response.status);
        return null;
      }
      return readSourcedOffers(await response.json());
    } catch (e) {
      console.error("[whatsapp] catalogue sourcing failed:", describeError(e));
      return null;
    }
  };

  /**
   * Which voice this sender is answered in.
   *
   * Null — the default — is both the common answer and the safe one. The RPC
   * re-checks consent and lifecycle on every call rather than trusting the
   * stored selection, so a voice revoked a moment ago stops speaking on the
   * next message. A lookup that fails is also null: a reply going out in the
   * ordinary voice is a far smaller problem than a reply not going out.
   *
   * Memoised per number for the life of one delivery, because a batch can carry
   * several messages from the same sender and this is a round trip each time.
   */
  const voiceByPhone = new Map<string, ResolvedVoice | null>();
  const resolveSenderVoice = async (waPhone: string): Promise<ResolvedVoice | null> => {
    if (voiceByPhone.has(waPhone)) return voiceByPhone.get(waPhone) ?? null;
    let resolved: ResolvedVoice | null = null;
    try {
      const { data, error } = await db.rpc("whatsapp_resolve_voice", { _wa_phone: waPhone });
      // No provider id is logged here or anywhere else on this path.
      if (error) console.error("[whatsapp] voice resolution failed:", describeError(error));
      else resolved = readResolvedVoice(data);
    } catch (e) {
      console.error("[whatsapp] voice resolution threw:", describeError(e));
    }
    voiceByPhone.set(waPhone, resolved);
    return resolved;
  };
  const [configuredOwner, featureConfig] = await Promise.all([ownerPhone(db), readFeatureConfig(db)]);
  const disabled = featureConfig.disabled;
  /**
   * Whether a feature may be executed at all this delivery.
   *
   * False only when the flag list could not be read. Every gate — the router,
   * the engine, and the word-driven capability parsers below — asks this same
   * value, so there is no door into a feature that skips it.
   */
  const configVerified = featureConfig.verified;
  if (!configVerified) {
    console.error("[whatsapp] feature configuration unverified — features fail closed for this delivery");
  }

  for (const incoming of messages) {
    /**
     * One id for this delivery, and for everything it causes.
     *
     * Generated per message rather than per request: a Meta payload can carry
     * several, and two messages sharing one id would be exactly the confusion
     * this exists to remove. Random and derived from nothing about the sender,
     * so it ties log lines to each other and to nobody.
     */
    const correlationId = newCorrelationId();

    /**
     * The message id this delivery has taken responsibility for, if any.
     *
     * Null until the claim succeeds, and null for a redelivery that decided to
     * skip — so the `finally` below can tell "we finished this" from "we never
     * started it", which are the two states that must not be confused.
     */
    let claimedMessageId: string | null = null;
    /** Set by the catch, so a failed delivery is never marked finished. */
    let handlingFailed = false;

    /**
     * The three things a failure needs, captured as they come into existence.
     *
     * `log` and `reply` are both made further down — after the correlation id,
     * after the sender's language — so the catch at the bottom of this block
     * could reach neither, and a delivery that threw produced one unstructured
     * console line and, for the sender, nothing at all. On 2026-09-06 two voice
     * notes hit that path: the transcript shows them arriving and shows no
     * answer, and the only trace was a line the diagnose workflow withholds
     * because it cannot vouch for what a `console.error` carries.
     *
     * `stage` is the other half. A normalised code says *what* kind of failure
     * it was and never *where*, and "unknown" is what a plain `Error` becomes —
     * so the same three words could be the claim, the rate limiter, the
     * transcription or the answer. It is set as the delivery walks, it is a
     * literal at every point, and it is the field that turns the next one of
     * these into a single line of a diagnose run.
     */
    let report: ReturnType<typeof createTelemetry> | null = null;
    let answerFailure: (() => Promise<void>) | null = null;
    let stage = "start";

    try {
      // Detection reruns on a transcript below, once there is one to read.
      let detected = detectLanguageCode(incoming.text);
      // The canned notices exist in Arabic and English; the model answers in the
      // sender's own language regardless.
      let language = detectLanguage(incoming.text);

      // ── Owner control centre ──────────────────────────────────────────
      //
      // Authorization is by configured number, checked before anything else.
      // A message from any other number is a customer message and is never
      // interpreted as a command, whatever it says.
      // A tap on Approve / Reject. The id names the order, so it is decided by its
      // own reference exactly like `/approve VX-…`; the button's title is never
      // read as a bare yes. Only the owner's number gets here.
      // The owner adds and removes the people who may read on the ISP desk.
      if (incoming.text && isOwner(incoming.from, configuredOwner)) {
        const staffCommand = parseIspStaffCommand(incoming.text);
        if (staffCommand) {
          await ispStaffAdmin(db, staffCommand, configuredOwner, { token, phoneNumberId, to: incoming.from });
          continue;
        }
      }

      // A member of staff: the same desk, the reads only, a waiting step of their own.
      // Anyone else's `/isp` stays an ordinary message. Long texts are never a username, so they cost no lookup.
      if (!isOwner(incoming.from, configuredOwner) && (incoming.selection || (incoming.text && incoming.text.length <= 80))) {
        const staffTap = incoming.selection ? parseIspTap(incoming.selection) : null;
        const staffText = !incoming.selection ? incoming.text : null;
        const staffCommand = staffText ? parseIspCommand(staffText) : null;
        const staffTyped = staffText ? parseIspTyped(staffText) : null;
        if (staffTyped) {
          // A shortcut from staff names the exact username: no searching, no wider reads.
          const staffNumber = await ispStaffNumberOf(db, incoming.from);
          if (staffNumber) {
            await ispShortcut(db, staffTyped, { token, phoneNumberId, to: incoming.from }, { key: ispStaffKey(staffNumber), staff: true });
            continue;
          }
        }
        const staffInput: IspInput | null = staffTap
          ? { type: "tap", tap: staffTap }
          : staffCommand
            ? { type: "command", lang: staffCommand.lang }
            : staffText && !staffText.trim().startsWith("/")
              ? { type: "text", text: staffText }
              : null;
        if (staffInput) {
          const staffNumber = await ispStaffNumberOf(db, incoming.from);
          if (staffNumber && (await handleIspOwner(db, staffInput, { token, phoneNumberId, to: incoming.from }, { key: ispStaffKey(staffNumber), staff: true }))) continue;
        }
      }

      if (incoming.selection && isOwner(incoming.from, configuredOwner)) {
        const ispTap = parseIspTap(incoming.selection);
        if (ispTap) {
          await handleIspOwner(db, { type: "tap", tap: ispTap }, { token, phoneNumberId, to: incoming.from });
          continue;
        }
        const tapped = parseOrderButton(incoming.selection);
        if (tapped) {
          await db.from("audit_logs").insert({
            action: "owner_command_order_decide",
            entity_type: "owner_command",
            entity_id: null,
            metadata: { kind: tapped.approve ? "approve" : "reject", reference: tapped.reference, via: "button" },
          });
          const outcome = await decideOrder(db, { kind: "decide", approve: tapped.approve, reference: tapped.reference, note: null }, (reference) => {
            EdgeRuntime.waitUntil(notifyBuyerByReference(db, { token, phoneNumberId }, reference));
          });
          if (token && phoneNumberId) await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: outcome });
          continue;
        }
        const edit = parseOrderEdit(incoming.selection);
        if (edit) {
          const say = async (body: string) => {
            if (token && phoneNumberId) await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body });
          };
          const show = async (message: Tappable) => {
            if (!token || !phoneNumberId) return;
            const sent = await sendWhatsAppInteractive({
              phoneNumberId, token, to: incoming.from, interactive: message.interactive as unknown as Record<string, unknown>,
            });
            if (!sent) await say(message.text);
          };
          if (edit.kind === "menu") {
            const { data: plans } = await db.from("billing_plans").select("id, name")
              .eq("is_active", true).gt("price_monthly_usd", 0).order("sort_order", { ascending: true });
            await show(ownerOrderEditMessage(edit.reference, plans ?? []));
            continue;
          }
          const actor = await ownerActorId(db);
          const { data, error } = await db.rpc("owner_edit_subscription_order", {
            _reference: edit.reference,
            _actor_id: actor,
            _plan_id: edit.kind === "plan" ? edit.plan : null,
            _months: edit.kind === "months" ? edit.months : null,
          });
          const order = (await listPendingOrders(db)).find((o) => o.reference_code === edit.reference);
          if (error || !(data as { ok?: boolean } | null)?.ok || !order) {
            await say("تعذّر تعديل الطلب. يمكن سبق البتّ فيه.");
          } else {
            await show(ownerOrderMessage(order));
          }
          continue;
        }
      }

      // Visionex Voice: the owner approves a sale, frees a code or stops one.
      const voiceDecision = parseVoiceDecision(incoming.selection);
      const voiceCommand = parseVoiceCommand(incoming.text);
      if ((voiceDecision || voiceCommand) && isOwner(incoming.from, configuredOwner)) {
        const say = async (to: string, body: string) => {
          if (token && phoneNumberId) await sendWhatsAppText({ phoneNumberId, token, to, body });
        };
        const actor = await ownerActorId(db);
        const { data } = voiceDecision
          ? await db.rpc("voice_decide", { _reference: voiceDecision.reference, _approve: voiceDecision.approve, _actor_id: actor })
          : await db.rpc("voice_manage", { _reference: voiceCommand!.reference, _action: voiceCommand!.action, _actor_id: actor });
        const done = data as { ok?: boolean; approved?: boolean; renewed?: boolean; wa_phone?: string; code?: string } | null;
        if (!done?.ok) {
          await say(incoming.from, "تعذّر تنفيذ طلب الصوت. يمكن سبق البتّ فيه.");
          continue;
        }
        if (voiceDecision && done.wa_phone) {
          // The buyer's own language, from their conversation.
          const { data: buyer } = await db.from("whatsapp_conversations").select("preferred_language")
            .eq("wa_phone", done.wa_phone).maybeSingle();
          const language = (buyer?.preferred_language as string | undefined) ?? "ar";
          const key = !done.approved ? "rejected" : done.renewed ? "renewed" : "approved";
          await say(done.wa_phone, voiceText(language, key, { code: done.code ?? "", url: VOICE_URL }));
        }
        await say(incoming.from, "تم.");
        continue;
      }

      // Visionex Reader: the owner approves a sale, frees a code or stops one.
      const readerDecision = parseReaderDecision(incoming.selection);
      const readerCommand = parseReaderCommand(incoming.text);
      if ((readerDecision || readerCommand) && isOwner(incoming.from, configuredOwner)) {
        const say = async (to: string, body: string) => {
          if (token && phoneNumberId) await sendWhatsAppText({ phoneNumberId, token, to, body });
        };
        const actor = await ownerActorId(db);
        const { data } = readerDecision
          ? await db.rpc("reader_decide", { _reference: readerDecision.reference, _approve: readerDecision.approve, _actor_id: actor })
          : await db.rpc("reader_manage", { _reference: readerCommand!.reference, _action: readerCommand!.action, _actor_id: actor });
        const done = data as { ok?: boolean; approved?: boolean; renewed?: boolean; wa_phone?: string; code?: string } | null;
        if (!done?.ok) {
          await say(incoming.from, "تعذّر تنفيذ طلب القارئ. يمكن سبق البتّ فيه.");
          continue;
        }
        if (readerDecision && done.wa_phone) {
          // The buyer's own language, from their conversation.
          const { data: buyer } = await db.from("whatsapp_conversations").select("preferred_language")
            .eq("wa_phone", done.wa_phone).maybeSingle();
          const language = (buyer?.preferred_language as string | undefined) ?? "ar";
          const key = !done.approved ? "rejected" : done.renewed ? "renewed" : "approved";
          await say(done.wa_phone, readerText(language, key, { code: done.code ?? "", url: READER_URL }));
        }
        await say(incoming.from, "تم.");
        continue;
      }

      // The owner's ISP desk: `/isp`, and the free text that answers it.
      if (incoming.text && isOwner(incoming.from, configuredOwner)) {
        const ispTyped = parseIspTyped(incoming.text);
        if (ispTyped) {
          await ispShortcut(db, ispTyped, { token, phoneNumberId, to: incoming.from }, { key: "owner", staff: false });
          continue;
        }
        const ispCommand = parseIspCommand(incoming.text);
        const ispInput: IspInput | null = ispCommand
          ? { type: "command", lang: ispCommand.lang }
          : incoming.text.trim().startsWith("/")
            ? null
            : { type: "text", text: incoming.text };
        if (ispInput && (await handleIspOwner(db, ispInput, { token, phoneNumberId, to: incoming.from }))) continue;
      }

      // «طلبات» on its own (the word the order template asks for): each waiting
      // order with its two buttons.
      if (incoming.text && isOwner(incoming.from, configuredOwner) && isBareOrdersReply(incoming.text)) {
        const waiting = (await listPendingOrders(db)).slice(0, 5);
        if (token && phoneNumberId) {
          if (waiting.length === 0) {
            await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: formatOrderList([]) });
          }
          for (const order of waiting) {
            const message = ownerOrderMessage(order);
            const sent = await sendWhatsAppInteractive({
              phoneNumberId, token, to: incoming.from, interactive: message.interactive as unknown as Record<string, unknown>,
            });
            if (!sent) await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: message.text });
          }
        }
        continue;
      }

      if (incoming.text && isOwner(incoming.from, configuredOwner)) {
        // Artwork takes fifteen seconds for a picture and a couple of minutes
        // for a clip. `background` is how `/image` and `/video` answer first
        // and render afterwards — the same seam the media jobs already use,
        // and without it the owner would watch a delivered message go
        // unanswered while Meta retried it.
        const reply = await handleOwnerCommand(db, incoming.from, incoming.text, {
          whatsapp: { token, phoneNumberId, to: incoming.from },
          background: (work) => EdgeRuntime.waitUntil(work),
        });
        if (reply) {
          if (token && phoneNumberId) {
            await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: reply });
          }
          continue;
        }
        // Not a slash command — fall through and treat it as an ordinary
        // message, answered exactly as a customer would be answered.
      }

      // ── Conversation record ───────────────────────────────────────────
      /**
       * The conversation row, read tolerantly.
       *
       * `deploy.yml` runs `Run DB migrations` and `Deploy → Supabase Edge
       * Functions` in parallel — both only `needs: gate` — so for a few minutes
       * on release day this function can be live against a schema that does not
       * yet have the columns it asks for. PostgREST answers the whole select
       * with an error in that case, `existing` comes back null, and every
       * conversation looks brand new: a second welcome, an insert that collides
       * with the unique phone number, and a customer who gets nothing back.
       *
       * So a failed read falls back to the columns that predate this release.
       * Everything the new ones drive has a safe default — no session, mirror
       * voice, no thread filter — and the assistant keeps answering until the
       * migration lands. The fallback costs one extra round trip on a path that
       * should never be taken twice in the lifetime of a deploy.
       */
      // Template literals, not `+`: Supabase's typed client reads the row
      // shape out of `.select()`'s argument at the type level, which only
      // works when TypeScript keeps it a string *literal* type. The `+`
      // operator always widens the result to plain `string`, which is why
      // every column read off `existing` below used to type as
      // `GenericStringError` — a supabase-js fallback for "the select
      // couldn't be parsed", not a sign the columns themselves were wrong.
      const SESSION_COLUMNS =
        `id, language, voice_mode, menu_sent_at, ai_thread_id, ai_thread_started_at, nav_path, current_feature, current_step, pending_operation, session_context, session_updated_at, ${PROFILE_COLUMNS}, `;
      const ESTABLISHED_COLUMNS =
        "escalated, escalated_at, escalation_reason, control, blocked_until, rate_notified_at, rate_limit_hits, preferred_language, summary, summary_updated_at, summarized_message_count, voice_replies, verbosity, pending_vision_mode, pending_vision_target, pending_vision_at, last_latitude, last_longitude, last_place, last_location_at";

      const firstRead = await db
        .from("whatsapp_conversations")
        .select(`${SESSION_COLUMNS}${ESTABLISHED_COLUMNS}`)
        .eq("wa_phone", incoming.from)
        .maybeSingle();
      let existing = firstRead.data;

      // The owner's own number is answered like a customer's: that is what it is for (testing the assistant). An
      // escalation flag on it - one word from the model that reads as a handover is enough to set it - would leave
      // the tester talking to nobody, so the flag is cleared here, in the row and in the database. A conversation the
      // owner has put under human control (`control`) is left exactly as they set it.
      if (existing && existing.escalated === true && isOwner(incoming.from, configuredOwner)) {
        existing = { ...existing, escalated: false, escalation_reason: null, escalated_at: null };
        await db
          .from("whatsapp_conversations")
          .update({ escalated: false, escalation_reason: null, escalated_at: null })
          .eq("wa_phone", incoming.from);
      }

      /**
       * Whether the profile columns could be read at all.
       *
       * False during the few minutes on release day when this function is live
       * against a schema the migration has not reached yet. Onboarding is
       * skipped entirely in that window: writing to a column that does not
       * exist would throw, and the alternative — asking a customer their date
       * of birth and then losing the answer — is worse than not asking. The
       * assistant keeps answering exactly as it did before this release, and
       * the first message after the migration lands starts the flow properly.
       */
      const profileReadable = !firstRead.error;

      if (firstRead.error) {
        console.error("[whatsapp] reading the session columns failed:", firstRead.error.code ?? "unknown");
        ({ data: existing } = await db
          .from("whatsapp_conversations")
          .select(`id, ${ESTABLISHED_COLUMNS}`)
          .eq("wa_phone", incoming.from)
          .maybeSingle());
      }

      // A message with no text of its own — a voice note, a photo, a pin —
      // says nothing about which language its sender speaks, and detection on
      // an empty string returns the English default. That default was then
      // written straight back over the conversation's own language and used
      // for every notice below it, which is why an Arabic sender whose voice
      // note could not be read was apologised to in English. What this
      // conversation last actually spoke is the more honest answer.
      const remembered = existing?.language as string | null | undefined;
      if (!incoming.text.trim() && isSupportedLanguage(remembered)) {
        detected = remembered;
        language = remembered === "ar" ? "ar" : "en";
      }

      let conversationId = existing?.id as string | undefined;
      const isNew = !conversationId;

      if (!conversationId) {
        const { data: created, error } = await db
          .from("whatsapp_conversations")
          .insert({ wa_phone: incoming.from, language: detected })
          .select("id")
          .single();
        if (error) throw error;
        conversationId = created.id as string;
      } else {
        await db
          .from("whatsapp_conversations")
          .update({ language: detected, last_message_at: new Date().toISOString() })
          .eq("id", conversationId);
      }

      /**
       * Structured logs, safe to read in a public CI log.
       *
       * The rule is no longer a habit, it is a function. `createTelemetry`
       * drops every field whose name is not on `TELEMETRY_FIELDS` and every
       * value that is not a count, a duration or an ASCII label — so a phone
       * number, a message body, a retrieved passage or a provider's response
       * body cannot be published by somebody adding a field to a log call.
       * This repository is public and its CI logs are world-readable, which
       * makes a log line a publication rather than a debugging convenience.
       *
       * `correlation` is the thread tying one delivery's lines together —
       * routing, transcription, retrieval, the provider call, the send — and
       * it is random rather than derived from the sender, so it joins log
       * lines up without joining a person up.
       *
       * Meta's own message id is deliberately not here. It decodes to the
       * sender's phone number, and `correlation` already does what it was
       * being used for. It remains in the database, on `wa_message_id`,
       * where deduplication needs the real value and where nothing public can
       * read it.
       *
       * Nothing here can throw. A delivery that answered the customer and
       * then died writing a log line would be redelivered by Meta and the
       * customer answered twice.
       */
      const startedAt = Date.now();
      const log = createTelemetry(
        {
          correlation: correlationId,
          conversation: conversationId,
          kind: engineMessageKind(incoming),
        },
        { startedAt },
      );
      report = log;
      stage = "received";
      log("received", { chars: questionTextLength(incoming), selection: !!incoming.selection });

      /**
       * Where map answers are remembered.
       *
       * Every geo service here is keyless and free, so this saves no credits.
       * What it protects is the usage policy — Nominatim asks for at most one
       * request per second and Overpass is a volunteer cluster, and this
       * channel called both once per message with no cache and no throttle.
       *
       * Both halves swallow their own failures and return the safe answer. A
       * cache that can break a lookup is worse than no cache, and `geoCached`
       * treats an unreachable store as a miss.
       */
      const geoStore: GeoCacheStore = {
        read: async (key) => {
          const { data } = await db
            .from("whatsapp_geo_cache")
            .select("value")
            .eq("cache_key", key)
            .gt("expires_at", new Date().toISOString())
            .maybeSingle();
          return data?.value ?? null;
        },
        write: async (key, value, ttlMs) => {
          await db.from("whatsapp_geo_cache").upsert({
            cache_key: key,
            value,
            expires_at: new Date(Date.now() + ttlMs).toISOString(),
          }, { onConflict: "cache_key" });
        },
      };

      /**
       * Where the live part of the finance, simulator, community and account
       * rows comes from. Each reads public data (a published simulation, an open
       * voice room, the public leaderboard) and returns null on any error — the
       * row's own sentence is the fallback.
       */
      const liveSources = (): LiveSources => ({
        leaderboard: async () => (await db.rpc("get_leaderboard", { result_limit: 10 })).data ?? null,
        simulations: async () =>
          (await db.from("simulations").select("title, points").eq("published", true).order("sort_order").limit(10))
            .data ?? null,
        rooms: async () =>
          (await db.from("voice_rooms").select("room_name").eq("is_active", true)
            .order("created_at", { ascending: false }).limit(10)).data ?? null,
        rates: () => fetchRates(),
      });

      /** One lookup, cached, with the outcome logged as a label and nothing else. */
      const viaCache = async <T>(
        key: string,
        kind: Parameters<typeof geoCached>[1],
        fetcher: () => Promise<T | null>,
      ): Promise<T | null> => {
        const result = await geoCached<T>(key, kind, geoStore, fetcher);
        // A kind and an outcome. Never the coordinate, which is the whole
        // reason the key is rounded in the first place.
        log("geo_lookup", { reason: kind, outcome: result.outcome });
        return result.value;
      };

      // What the transcript records for a message with no text of its own.
      //
      // A pin is logged as `[location]` and nothing more: the coordinates live
      // in their own columns, which are cleared on their own short clock, and
      // copying them into a transcript kept for ninety days would quietly undo
      // that. The kind is also named where it was not before — an attachment
      // with no caption used to be filed as the literal string
      // `[undefined]`, which tells whoever reads the transcript nothing.
      const transcriptBody = incoming.text
        || (incoming.location ? "[location]" : "")
        || `[${incoming.unsupportedType ?? incoming.media?.kind ?? "empty"}]`;

      // ── Claiming this message, before anything expensive happens ─────────
      //
      // Meta redelivers on any non-200, so the same message id can arrive
      // twice. The unique index on wa_message_id makes the retry a no-op
      // instead of a second transcription, a second model call and a duplicate
      // reply — and the claim is taken here, above the rate limiter and far
      // above any provider, so nothing is ever paid for twice.
      //
      // What is new is that the claim records whether the work *finished*. It
      // did not before, and a delivery that died halfway therefore left the row
      // inserted and the customer unanswered: Meta redelivered, the insert
      // collided, and the retry was discarded as a duplicate. The mechanism
      // that made retries safe was also the one that made recovery impossible,
      // and the result was silence — which for a blind sender is the worst
      // outcome this system has.
      const claimedAt = new Date().toISOString();
      const { error: dupe } = await db.from("whatsapp_messages").insert({
        conversation_id: conversationId,
        direction: "inbound",
        wa_message_id: incoming.messageId,
        body: transcriptBody,
        processing_state: "processing",
        processing_started_at: claimedAt,
      });

      if (dupe) {
        if (dupe.code !== "23505") throw dupe;

        // Somebody already claimed this id. `claimDecision` is a pure function
        // of the row and the clock, so which of the three answers this is can be
        // driven directly by the suite.
        const { data: prior } = await db
          .from("whatsapp_messages")
          .select("processing_state, processing_started_at")
          .eq("wa_message_id", incoming.messageId)
          .maybeSingle();

        const claim = claimDecision(prior, Date.now());
        log("redelivery", {
          outcome: claim.action,
          reason: claim.action === "skip" ? claim.reason : "recovered",
        });
        if (claim.action === "skip") continue;

        // Retake it, so a third delivery arriving now sees work in flight
        // rather than a second abandoned claim to rescue.
        await db
          .from("whatsapp_messages")
          .update({ processing_state: "processing", processing_started_at: claimedAt })
          .eq("wa_message_id", incoming.messageId);
      }

      // From here the work is ours, and the `finally` at the bottom of the loop
      // is what marks it finished. Set after the claim rather than before, so a
      // message this delivery decided to skip is never marked done by it.
      claimedMessageId = incoming.messageId;
      stage = "claimed";

      /**
       * Whether the message being answered was itself spoken.
       *
       * The whole of the default behaviour: somebody who sends a voice note
       * has already said how they want to be answered, and somebody who typed
       * has said the opposite in the same breath.
       */
      const spokenInput = incoming.media?.kind === "audio";

      /**
       * Whether the sender asked, in writing, to be answered out loud.
       *
       * The other half of the same question. Somebody typing «ابعتلي نشرة
       * صوتية» has said how they want to be answered just as plainly as
       * somebody who recorded a voice note, and until this existed there was no
       * way to say it at all — the request was read, the answer was written
       * out, and the one part of it the sender actually asked for was dropped.
       *
       * Read from the sender's own words, so a transcript cannot trigger it by
       * accident: a voice note is already spoken back by `spokenInput`.
       */
      const voiceRequested = !spokenInput && wantsSpokenReply(incoming.text);
      /**
       * Set only by "read it to me" (see `whatsappReadAloud.ts`): how many voice
       * notes this turn's reply may be, and the sentence that replaces it if none
       * could be made. An ordinary answer is one note and the generic failure.
       */
      let readAloud = false;
      let spokenParts: number | undefined;
      let failureNoticeText: string | null = null;

      /**
       * Where this sender is, loaded from the row they already have.
       *
       * `readSession` is tolerant: a path naming a node this build no longer
       * has resolves to the main menu rather than throwing. Somebody mid-task
       * should never meet an error because the menu was reorganised under them.
       */
      let session = readSession(existing as Record<string, unknown> | null);

      // A tap on one of the delete-my-account buttons is the same as typing its
      // words. Translated here, before the gate and the flow read the message,
      // so there is one path and a gated sender's tap is not refused for being
      // a tap. An id that is not ours is left exactly as it was.
      if (incoming.selection && isAccountTap(incoming.selection)) {
        const words = textForAccountTap(incoming.selection, session.step);
        if (words) {
          incoming.text = words;
          incoming.selection = undefined;
        }
      }

      /** Written once per message, whatever route it took. */
      const saveSession = async () => {
        await db
          .from("whatsapp_conversations")
          .update(sessionColumns(session, new Date().toISOString()))
          .eq("id", conversationId);
      };


      /**
       * The language the interface is written in for this message.
       *
       * Declared here rather than half way down because the menus, the
       * onboarding questions and the model all have to agree about it, and
       * three places resolving it separately is three places to disagree.
       *
       * The message wins when it says what language it is; the stored
       * preference settles everything it does not — a bare number, an emoji, a
       * photo with no caption. Somebody who tapped Français and then quoted an
       * English product name is still writing French, because `replyLanguage`
       * wants a script that carries half the message before it switches.
       */
      let answerLanguage = replyLanguage(detected, existing?.preferred_language as string | null, incoming.text);

      /**
       * The language the *parsers* read, which is not the language anything is
       * said in any more.
       *
       * This was `noticeLanguage`, and it was the narrow pair every feature's
       * words were written in. Nothing is written in it now: the refusals, the
       * forecast, the neighbourhood, the bazaar, the camera modes and the
       * preference confirmations all take `answerLanguage` and exist in all
       * twenty. What is left is one line — handing a menu leaf's `phrase` to
       * the parser that answers it. Those parsers match Arabic and English
       * words, so a Turkish sender who taps *Weather* has to reach them with
       * the word "weather", and then gets a forecast written in Turkish.
       *
       * Widening this is widening the *parsers*, which is a different piece of
       * work with a different risk: a false match there answers the wrong
       * question, where a missing translation only reads oddly.
       */
      let parserLanguage: "ar" | "en" = answerLanguage === "ar" ? "ar" : "en";

      /**
       * One reply, in one medium, sent exactly once.
       *
       * The medium is decided by `replyMedium` and by nothing here: a voice
       * note is answered out loud and only out loud, a typed message in writing
       * and only in writing, and the interface — menus, onboarding, refusals —
       * is always text. Nobody receives the same answer twice in two forms.
       *
       * The transcript records the words whichever way they travelled, so a
       * spoken answer is still readable by whoever triages the thread later,
       * and `medium` is the only record that it was *heard* rather than read.
       */
      /** The words that went out last, so the same ones cannot go out twice. */
      let lastSentBody: string | null = null;

      /** Where the next reply is being said: ordinary fixed replies, or a spoken pleasantry (see localAck.ts). */
      let phraseContext: PhraseContext = "fixed_reply";

      /**
       * Buttons under the next written reply: the default for its kind, none
       * (`false`) or another set. Set only around one `reply` call by the two
       * wrappers below, so `reply` keeps its two-argument shape.
       */
      let followUpMode: FollowUpContext | false | undefined;
      // Set only around the delete-my-account replies: those carry their own
      // buttons (Delete / Keep / Skip / Cancel) instead of back / menu / help.
      let accountButtonSet: AccountButtonSet | null = null;
      const replyAccount = async (set: AccountButtonSet, body: string, kind: string) => {
        accountButtonSet = set;
        try {
          await reply(body, kind);
        } finally {
          accountButtonSet = null;
        }
      };
      const replyWith = async (mode: FollowUpContext | false | undefined, body: string, kind: string) => {
        followUpMode = mode;
        try {
          await reply(body, kind);
        } finally {
          followUpMode = undefined;
        }
      };

      const reply = async (body: string, kind: string) => {
        // ── Two things that must never be sent ──────────────────────────────
        //
        // Nothing at all: WhatsApp rejects an empty message outright, so a
        // blank body is not a quiet no-op — it is a failed send, an error in
        // the log, and a customer who got no reply to a question the assistant
        // believed it had answered.
        //
        // The same thing twice: deduplication stops one *inbound* message being
        // answered twice, and this stops one delivery saying the same words
        // twice — two branches that both believed they owned the message, or a
        // split answer whose parts collapsed into one. Neither is common; both
        // read to somebody using a screen reader as the assistant stuttering.
        if (!isSendable(body)) {
          log("reply_suppressed", { replyKind: kind, reason: "empty" });
          return;
        }
        if (isRepeatOf(body, lastSentBody)) {
          log("reply_suppressed", { replyKind: kind, reason: "duplicate" });
          return;
        }
        lastSentBody = body;

        const medium = replyMedium({ spokenInput, voiceRequested, body });
        const { data: written } = await db.from("whatsapp_messages").insert({
          conversation_id: conversationId,
          direction: "outbound",
          body,
          kind,
          medium,
        }).select("id").maybeSingle();
        if (!token || !phoneNumberId) return;

        // The two ways of sending, handed to the policy rather than chosen
        // here. Production passes these; the suite passes counters, which is
        // what lets it assert the transport of a whole conversation without a
        // Meta account or a synthesis bill.
        const delivered = await deliverReply(
          {
            body,
            kind,
            spokenInput,
            voiceRequested: voiceRequested || readAloud,
            spokenParts,
            failureNotice: failureNoticeText ?? say("failed", answerLanguage),
            trace: correlationId,
          },
          {
            // Written replies carry reply buttons — back, the main menu, help —
            // directly under the words (see whatsappFollowUps.ts). Typing the same
            // words keeps working: every id is a control the router already knows.
            sendText: async (text) => {
              if (accountButtonSet) {
                await sendTappable(
                  { phoneNumberId, token, to: incoming.from, trace: correlationId },
                  accountButtons(accountButtonSet, text, answerLanguage),
                );
                return true;
              }
              const context = followUpMode === false ? null : (followUpMode ?? defaultFollowUp(kind));
              const buttons = context ? followUpMessage(text, context, answerLanguage) : null;
              if (!buttons) return sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: text });
              if (buttons.lead && !(await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: buttons.lead }))) return false;
              await sendTappable({ phoneNumberId, token, to: incoming.from, trace: correlationId }, buttons.tappable);
              return true;
            },
            speak: async (text) => {
              // Prerecorded phrases (off unless WHATSAPP_LOCAL_AUDIO=1 and the processing service is configured).
              const local = localSpeechResolver((name) => Deno.env.get(name), {
                preferred: answerLanguage,
                context: phraseContext,
                report: (event) => log("local_audio", { reason: event.id, language: event.language, outcome: event.reason ?? event.outcome }),
              });
              const spoken = await speakReply({ phoneNumberId, token, to: incoming.from, text, maxParts: spokenParts, trace: correlationId, cache: speechCache, local, voice: await resolveSenderVoice(incoming.from), ops: { synthesise: (text, spoken) => synthesiseSpeech({ text, spoken, record: (execution) => recordTtsInBackground(execution, db) }) } });
              if (spoken || !local || !isRegisteredPhrase(text, phraseContext)) return spoken;
              // A registered phrase with no usable recording goes out as its written copy: never synthesised, never lost.
              return sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: text });
            },
          },
        );

        // A synthesis that failed did not travel by voice, whatever was written
        // a moment ago. The row is corrected rather than left claiming a voice
        // note nobody received — that column is what "is the voice reply
        // broken?" is answered from.
        if (delivered.spokenFailed && written?.id) {
          await db.from("whatsapp_messages").update({ medium: "text" }).eq("id", written.id);
        } else if (readAloud && delivered.medium !== medium && written?.id) {
          // "Read it to me" travels by voice whatever the question's own medium
          // was, and the row records what actually went out.
          await db.from("whatsapp_messages").update({ medium: delivered.medium }).eq("id", written.id);
        }

        log("replied", {
          replyKind: kind,
          chars: body.length,
          medium: delivered.medium,
          sent: delivered.sent,
          spokenFailed: delivered.spokenFailed,
        });
      };

      /**
       * The sentence a delivery that threw still manages to send.
       *
       * Handed to the catch at the bottom of this block, which cannot reach
       * `reply` or `answerLanguage` itself — they are made here, and a failure
       * before this line has neither. It is set as soon as both exist, which is
       * as early as anything can be said at all.
       *
       * Silent when something already went out. An error *after* an answer was
       * delivered — a metering write, a background drain — is not a question
       * left hanging, and following a real answer with "something went wrong"
       * would take a delivery that worked and make it read as one that did not.
       * `lastSentBody` is the record of that, and it is the same guard `reply`
       * uses to refuse saying one thing twice.
       */
      answerFailure = async () => {
        if (lastSentBody !== null) return;
        await reply(featureErrorNotice(answerLanguage), "unsupported");
      };

      /**
       * Where every tappable message goes, and how it reaches the transcript.
       *
       * One object, built once, handed to the shared builders in
       * `whatsappInteractive.ts`. Nothing below writes a Meta payload by hand:
       * the authentication, the retry policy and the never-log-the-body rule
       * live in the sender, and this webhook stays orchestration.
       *
       * The transcript records the *text* twin whichever version went out, so
       * whoever triages the thread later reads what was offered rather than a
       * blank where an interactive message used to be. Filed as canned text, so
       * a ten-row menu is never replayed to the model as a turn of the
       * conversation and never spends the history budget on something nobody
       * said.
       */
      const delivery: Delivery = {
        phoneNumberId,
        token,
        to: incoming.from,
        trace: correlationId,
        // No `record`: `sendChoices` is the only sender through this delivery
        // and writes its own row first, with the medium. A second writer here
        // filed every menu in the transcript twice.
      };

      /**
       * Offer a menu — any menu, named by its node id.
       *
       * Rows with names on them, and the same names as words when Meta refuses
       * the interactive version: it does that outright outside the 24-hour
       * service window, and for a row title one character too long. A menu that
       * exists only inside a modal is a menu half this audience cannot reach,
       * so the names always go out either way — and the router resolves a name
       * typed back against the menu in view, which is what makes the text copy
       * something a person can act on rather than something they can only read.
       */
      /**
       * One tappable message, delivered and recorded.
       *
       * The part of `sendMenu` that is not about the catalog: record the words
       * before sending, send in the medium the sender used, and correct the row
       * if a spoken delivery failed and the tappable one went instead. Anything
       * that offers choices needs all three, and a second copy of them would be
       * a second delivery-medium policy — which is exactly the mistake the
       * comment inside `sendMenu` was written about.
       */
      const sendChoices = async (
        message: Tappable,
        kind: string,
      ): Promise<MenuDelivery> => {
        const { data: menuRow } = await db.from("whatsapp_messages").insert({
          conversation_id: conversationId,
          direction: "outbound",
          body: message.text,
          kind,
          medium: replyMedium({ spokenInput, body: message.text }),
        }).select("id").maybeSingle();

        // Recorded, but with nothing to send it through. Reported as undelivered
        // rather than as an absent answer, which is what a null would have made
        // every caller re-derive.
        if (!token || !phoneNumberId) return MENU_NOT_DELIVERED;

        const shown = await deliverMenu(
          { message, spokenInput },
          {
            tap: (tappable) => sendTappable(delivery, tappable),
            speak: async (text) =>
              speakReply({ phoneNumberId, token, to: incoming.from, text, trace: correlationId, cache: speechCache, voice: await resolveSenderVoice(incoming.from), ops: { synthesise: (text, spoken) => synthesiseSpeech({ text, spoken, record: (execution) => recordTtsInBackground(execution, db) }) } }),
          },
        );
        // A message that could not be spoken went out as a tappable one
        // instead, so the row is corrected rather than left claiming a voice
        // note nobody heard — the same correction `reply` makes, for the same
        // reason: that column is what "is the voice reply broken?" is answered
        // from.
        if (shown.spokenFailed && menuRow?.id) {
          await db.from("whatsapp_messages").update({ medium: "text" }).eq("id", menuRow.id);
        }
        return shown;
      };

      const sendMenu = async (
        nodeId: string,
        lang: Language,
        options: { note?: string } = {},
      ) => {
        // A leaf has no children to list. It is reachable here after a cancel,
        // which leaves the sender standing inside the feature they cancelled,
        // and the honest answer is the menu that feature sits in.
        const target = childrenOf(nodeId).length > 0
          ? nodeId
          : (nodeById(nodeId)?.parent ?? ROOT_ID);

        // A note has to travel as its own message or it is lost: an interactive
        // list's body is its own fixed text, so "that option has moved" goes
        // out first and the list follows. It obeys the medium rule like
        // everything else — spoken to somebody who spoke.
        if (options.note) await reply(options.note, "welcome");

        const message = menuMessage(target, lang, disabled);
        if (!message) return;

        // Recorded before it is sent, and recorded as words either way, so the
        // thread reads as a conversation for whoever triages it later — and
        // delivered in the medium the sender used. Both live in `sendChoices`,
        // because the medium comes from `replyMedium` and from nothing else. It
        // used to be decided inline — `spokenInput ? "voice" : "text"` — which
        // was a second delivery-medium policy that happened to agree with the
        // real one. Two policies that agree today are two policies that will
        // disagree the first time one of them learns something, and this one
        // would not have learned that a menu with nothing speakable in it goes
        // out as text.
        //
        // A voice sender hears the menu and is shown nothing. That works
        // because a name is a way to choose: the router resolves a row's title
        // against the menu in view, and the old numbers still resolve too.
        await db
          .from("whatsapp_conversations")
          .update({ menu_sent_at: new Date().toISOString() })
          .eq("id", conversationId);

        const shown = await sendChoices(message, "welcome");
        log("menu", { node: target, medium: shown.medium, sent: shown.sent, spokenFailed: shown.spokenFailed });
      };

      // Every inbound message drains the queue, whatever it is. The queue was
      // meant to work that way from the start (see the comment above), but only
      // the branches that queue something ever called the drain, so a job that
      // failed once sat there until somebody asked for another conversion —
      // which is how two PDFs stayed unconverted for hours. Cheap when empty.
      const drainOneMediaJob = () =>
        runQueuedMediaJob({ db, correlationId, log, here: { conversationId, from: incoming.from, reply } });
      if (token && phoneNumberId) EdgeRuntime.waitUntil(drainOneMediaJob());

      /**
       * The latest headlines, fetched and delivered.
       *
       * The same query `/news` runs — published only, newest first — against
       * the same table, which already carries a public read policy. Breaking
       * news is excluded exactly as the website excludes it from its grid.
       *
       * Returns whether a list went out, so the caller can tell an empty feed
       * from a broken one without reading the reply back.
       */
      /**
       * The headlines: filtered to a section when one was named, and read out
       * when the sender cannot use a list.
       *
       * ── Why a section can come back empty and that is not an error ─────────
       *
       * `news-generate` writes one article per category per run, but only for
       * the categories it had something real to say about — so "technology"
       * having nothing today is ordinary. Answering that with "there is no
       * news" would be false, and answering it with the mixed list as though
       * nothing had been asked would be quietly ignoring half the message. It
       * says which of the two happened, then shows the latest.
       */
      // The sender's language where the table has none yet; written back so the
      // next reader in that language costs nothing.
      const localizeNews = (articles: NewsArticle[]) =>
        withTranslations({
          articles,
          language: answerLanguage,
          languageName: LANGUAGE_ENDONYM[answerLanguage],
          provider: chainProvider(),
          local: async (text, language) => {
            const result = await translateLocally({ text, language });
            log("news_translate", result.ok ? { ok: true, ms: result.ms } : { ok: false, reason: result.reason });
            return result.ok ? result.text : null;
          },
          save: async (id, translations) => {
            await db.from("news_articles").update({ translations }).eq("id", id);
          },
        });

      const showNews = async (
        options: { note?: string; category?: string | null } = {},
      ): Promise<boolean> => {
        const load = async (category: string | null) => {
          const query = db
            .from("news_articles")
            .select("id, title, description, category, published_at, translations")
            .eq("published", true)
            .neq("category", NEWS_EXCLUDED_CATEGORY);
          return await (category ? query.eq("category", category) : query)
            .order("published_at", { ascending: false, nullsFirst: false })
            .limit(NEWS_LIST_SIZE);
        };

        const asked = options.category ?? null;
        let { data, error } = await load(asked);
        let note = options.note;

        // A section with nothing in it today. Say so, and show the latest
        // rather than leaving somebody who asked for technology news holding
        // one sentence about there being none.
        if (!error && asked && readArticles(data).length === 0) {
          note = say("newsTopicEmpty", answerLanguage);
          ({ data, error } = await load(null));
        }

        if (error) {
          console.error("[whatsapp] news lookup failed:", describeError(error));
          log("news", { outcome: "unavailable" });
          await reply(say("newsUnavailable", answerLanguage).replace("{url}", NEWS_URL), "unsupported");
          return false;
        }

        const articles = await localizeNews(readArticles(data));
        if (articles.length === 0) {
          log("news", { outcome: "empty" });
          await reply(say("newsEmpty", answerLanguage).replace("{url}", NEWS_URL), "reply");
          return false;
        }

        if (note) await replyWith(false, note, "reply");

        // A list message cannot be a voice note, and a sender who asked out
        // loud — or who asked, in writing, for a spoken bulletin — cannot use
        // rows. The same five articles go out as one paragraph instead, which
        // `reply` then speaks because the same two facts decide its medium.
        if (spokenInput || voiceRequested) {
          await reply(
            newsBulletin({
              articles,
              language: answerLanguage,
              heading: say("newsHeading", answerLanguage),
            }),
            "reply",
          );
          log("news", { outcome: "bulletin", count: articles.length });
          return true;
        }

        await sendNewsList(
          delivery,
          articles.map((article) => ({ id: article.id, ...articleText(article, answerLanguage) })),
          answerLanguage,
        );
        log("news", { outcome: "list", count: articles.length });
        return true;
      };

      /**
       * The subscriber's daily bulletin.
       *
       * `claim_whatsapp_news` is the gate: it recognises the sender by number
       * and takes today's turn in the same statement, so two messages in the
       * same second cannot both be answered. Returns whether this message was
       * handled — false means "not a subscriber", and the ordinary headlines
       * follow. A bulletin that could not be sent hands the turn back.
       */
      const deliverDailyDigest = async (): Promise<boolean> => {
        const phone = incoming.from.replace(/[^0-9]/g, "");
        const { data, error } = await db.rpc("claim_whatsapp_news", { p_phone: phone });
        if (error) {
          console.error("[whatsapp] news claim failed:", describeError(error));
          return false;
        }
        const row = Array.isArray(data) ? data[0] : null;
        const status = row && typeof row.status === "string" ? row.status : "not_subscribed";
        if (status === "already") {
          log("news", { outcome: "digest_already" });
          await reply(say("newsDigestAlready", answerLanguage).replace("{url}", NEWS_URL), "reply");
          return true;
        }
        if (status !== "claimed") return false;

        const release = () => db.rpc("release_whatsapp_news", { p_phone: phone });
        try {
          const since = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
          const { data: rows, error: loadError } = await db
            .from("news_articles")
            .select("id, title, description, category, published_at, translations, source_url, source_name")
            .eq("published", true)
            .neq("category", NEWS_EXCLUDED_CATEGORY)
            .gte("published_at", since)
            .order("published_at", { ascending: false, nullsFirst: false })
            .limit(40);
          const text = loadError ? "" : dailyDigest({
            articles: await localizeNews(readArticles(rows)),
            language: answerLanguage,
            heading: say("newsDigestHeading", answerLanguage),
            categories: digestCategories(row?.topics),
          });
          if (!text) {
            await release();
            return false;
          }
          await reply(text, "reply");
          log("news", { outcome: "digest" });
          return true;
        } catch (e) {
          await release();
          throw e;
        }
      };

      /**
       * The VisionKids stories, as a list somebody can tap.
       *
       * `kids_stories` is the table /kids reads on the site, and the filter is
       * the site's filter: published, and with pages to send. A story whose
       * text lives in branching nodes rather than pages is a story this channel
       * cannot tell — it is left out of the list rather than offered as a row
       * that answers a tap with nothing.
       *
       * Ordered newest first, then the sender's own language to the top. Every
       * story published today is English, so that ordering changes nothing
       * today; it is here so the first Arabic story does not arrive fourth.
       */
      /**
       * A medicine, by whatever name somebody typed.
       *
       * openFDA first, on brand *or* generic — the two names for the same box.
       * If that finds nothing, RxNav is asked what the word was probably meant
       * to be ("panadool" → "Panadol") and openFDA is asked once more. Two
       * lookups at most, both keyless, both with their own deadline.
       *
       * Returns "unavailable" for a source that could not be reached and
       * `null` for one that answered and had nothing: the sender is told
       * different things, because "try again" and "check the spelling" are
       * different instructions.
       */
      const lookupMedicine = async (
        query: string,
      ): Promise<ReturnType<typeof readLabel> | "unavailable"> => {
        const fetchJson = async (url: string): Promise<unknown | "unavailable"> => {
          try {
            const response = await fetch(url, {
              signal: AbortSignal.timeout(MEDICINE_TIMEOUT_MS),
              headers: { accept: "application/json" },
            });
            // openFDA answers 404 for "no such drug", which is an answer.
            if (response.status === 404) return null;
            if (!response.ok) return "unavailable";
            return await response.json();
          } catch (e) {
            console.error("[whatsapp] medicine lookup failed:", describeError(e));
            return "unavailable";
          }
        };

        const term = query.replace(/["\\]/g, " ").trim().slice(0, 60);
        if (!term) return null;
        const encoded = encodeURIComponent(term);

        const first = await fetchJson(
          `https://api.fda.gov/drug/label.json?search=(openfda.brand_name:"${encoded}"+OR+openfda.generic_name:"${encoded}")&limit=1`,
        );
        if (first === "unavailable") return "unavailable";
        const found = readLabel(first);
        if (found) return found;

        // Nothing under that spelling. Ask the vocabulary what was meant.
        const approximate = await fetchJson(
          `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encoded}&maxEntries=1`,
        );
        if (approximate === "unavailable") return null;
        const rxcui = readApproximate(approximate);
        if (!rxcui) return null;

        const properties = await fetchJson(`https://rxnav.nlm.nih.gov/REST/rxcui/${rxcui}/properties.json`);
        if (properties === "unavailable") return null;
        const corrected = readRxName(properties);
        if (!corrected || corrected.toLowerCase() === term.toLowerCase()) return null;

        const second = await fetchJson(
          `https://api.fda.gov/drug/label.json?search=(openfda.brand_name:"${encodeURIComponent(corrected)}"+OR+openfda.generic_name:"${encodeURIComponent(corrected)}")&limit=1`,
        );
        if (second === "unavailable") return "unavailable";
        return readLabel(second);
      };

      const showStories = async (options: { note?: string } = {}): Promise<boolean> => {
        const { data, error } = await db
          .from("kids_stories")
          .select("slug, title, subtitle, age_group, language")
          .eq("status", "published")
          .gt("page_count", 0)
          .order("published_at", { ascending: false, nullsFirst: false })
          .limit(KIDS_LIST_SIZE);

        if (error) {
          console.error("[whatsapp] kids stories lookup failed:", describeError(error));
          log("kids", { outcome: "unavailable" });
          await reply(say("kidsUnavailable", answerLanguage).replace("{url}", KIDS_URL), "unsupported");
          return false;
        }

        const stories = orderForLanguage(readStories(data), answerLanguage);
        if (stories.length === 0) {
          log("kids", { outcome: "empty" });
          await reply(say("kidsEmpty", answerLanguage).replace("{url}", KIDS_URL), "reply");
          return false;
        }

        if (options.note) await replyWith(false, options.note, "reply");
        await sendChoices(
          kidsMessage({
            stories: stories.map((story) => ({
              id: kidsRowId(story.slug),
              title: story.title,
              description: storyRowSubtitle(story),
            })),
            language: answerLanguage,
          }),
          "reply",
        );
        log("kids", { outcome: "list", count: stories.length });
        return true;
      };

      /**
       * One song, delivered as far as the rights actually allow.
       *
       * A complete recording only when it is freely licensed — Wikimedia
       * Commons, where the licence is a condition of the file being there —
       * and otherwise the publisher's own thirty-second preview beside the
       * link that plays the whole track where it is sold. Which of the two
       * arrived is said in the message, not implied by its length.
       *
       * The sentence is sent before the audio in both cases. A clip that
       * arrives first is thirty seconds of somebody wondering what they are
       * listening to and why it stopped — and for a sender who cannot see the
       * screen, the caption underneath is not an explanation, it is a thing
       * they reach after the confusion has already happened.
       *
       * Every failure lands on the link: a song nobody could download is still
       * a song somebody can go and play.
       */
      const deliverSong = async (song: Song): Promise<void> => {
        /** Fetch, upload and send one address. False if any of the three fails. */
        const sendAudioFrom = async (url: string): Promise<boolean> => {
          // fetchAudio keeps the song hosts' own allowlist and size cap; the
          // delivery checks the bytes, uploads and sends, retrying what is
          // transient. The sentence about the song was sent before this.
          const audio = await fetchAudio(url).catch(() => null);
          if (!audio) return false;
          // Narrowed at the top of the handler (`if (!token || !phoneNumberId)`);
          // every other call site in this file relies on the same guarantee,
          // and TypeScript's narrowing does not carry into a doubly-nested
          // closure stored in a variable rather than invoked inline. Asserted,
          // not re-checked, so a missing-credentials delivery still logs and
          // continues exactly as it does everywhere else in this function.
          const delivered = await deliverAsset({
            phoneNumberId: phoneNumberId!,
            token: token!,
            to: incoming.from,
            asset: { bytes: audio.bytes, mimeType: audio.mimeType, fileName: "visionex-song" },
          });
          log("asset_delivery", { flow: "song", ...deliveryLogFields(delivered, "bytes", audio.mimeType) });
          return delivered.outcome.startsWith("delivered_");
        };

        // The free recording is tried first and is allowed to fail all the way
        // through. Commons stores its audio as Ogg and Meta documents Ogg
        // support as Opus-only, so an upload here may be refused for a reason
        // no check on this side can see. When it is, the sender still gets the
        // preview — the alternative is a caption promising a recording that
        // never arrives.
        const free = await findFreeRecording(song).catch(() => null);
        if (free) {
          await reply(
            formatFreeRecording({ song, recording: free, language: answerLanguage }),
            "reply",
          );
          if (await sendAudioFrom(free.audioUrl)) {
            log("songs", { outcome: "free", sent: true });
            return;
          }
          log("songs", { outcome: "free", sent: false });
        }

        if (song.previewUrl) {
          await reply(formatPreview({ song, language: answerLanguage }), "reply");
          const sent = await sendAudioFrom(song.previewUrl);
          // Nothing about the track is logged beyond which kind of audio it
          // was: what somebody listens to is theirs.
          log("songs", { outcome: "preview", sent });
          if (sent) return;
        }

        // Nothing playable survived. The link still plays the whole thing, and
        // saying so is more use than an apology.
        log("songs", { outcome: "link" });
        await reply(formatLinkOnly({ song, language: answerLanguage }), "reply");
      };

      // ── The montage's files ────────────────────────────────────────────
      // Declared above the gate: the free week's studio keeps files too.
      const montageItems = async (draftId: string): Promise<MontageItem[]> => {
        const { data, error } = await db
          .from("whatsapp_montage_items")
          .select("role, media_id, media_kind")
          .eq("conversation_id", conversationId)
          .eq("draft_id", draftId)
          .order("sent_at")
          .order("created_at")
          .limit(MONTAGE_MAX_ITEMS + 3);
        if (error) throw error;
        return (data ?? []).map((row) => ({
          role: row.role as MontageItem["role"],
          id: row.media_id as string,
          kind: row.media_kind as MontageItem["kind"],
        }));
      };

      /**
       * One answer for a batch of files. Every delivery waits a moment, and only
       * the one that kept the newest file speaks, so an album of ten pictures is
       * one message for a screen reader rather than ten.
       */
      const announceMontageFiles = async (draftId: string): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, MONTAGE_SETTLE_MS));
        const { data: newest } = await db
          .from("whatsapp_montage_items")
          .select("wa_message_id")
          .eq("conversation_id", conversationId)
          .eq("draft_id", draftId)
          .order("created_at", { ascending: false })
          .order("wa_message_id", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (newest?.wa_message_id !== incoming.messageId) return;
        // Not after the sender has moved on: read again, not from this delivery.
        const { data: held } = await db
          .from("whatsapp_conversations")
          .select("pending_operation")
          .eq("id", conversationId)
          .maybeSingle();
        const now = readMontageDraft(
          held?.pending_operation as Parameters<typeof readMontageDraft>[0],
          Date.now(),
        );
        if (now?.draftId !== draftId || !isCollecting(now.stage)) return;
        await sendTappable(
          delivery,
          montageReceived(await montageItems(draftId), answerLanguage, now.trial ? undefined : now.stage),
        );
      };

      /** One row per file. The conversation is deliberately not written here. */
      const keepMontageFile = async (draft: MontageDraft, item: MontageItem): Promise<void> => {
        // A few past the most that can be used, so that the extra is mentioned.
        if ((draft.items?.length ?? 0) < MONTAGE_MAX_ITEMS + 3) {
          const { error } = await db.from("whatsapp_montage_items").insert({
            wa_message_id: incoming.messageId,
            conversation_id: conversationId,
            draft_id: draft.draftId,
            role: item.role,
            media_id: item.id,
            media_kind: item.kind,
            sent_at: new Date(incoming.sentAt ? incoming.sentAt * 1000 : Date.now()).toISOString(),
          });
          if (error && error.code !== "23505") {
            console.error("[whatsapp] could not keep a montage file:", describeError(error));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            return;
          }
        }
        EdgeRuntime.waitUntil(
          announceMontageFiles(draft.draftId).catch((error) =>
            console.error("[whatsapp] could not announce montage files:", describeError(error))
          ),
        );
      };

      // ── Subscription gate ─────────────────────────────────────────────
      //
      // Before the rate limiter, the allowance, onboarding, transcription and
      // every model: a sender without an active paid plan is advised to
      // subscribe, five times a day at most, then nothing. The message is already claimed and recorded above, so the
      // transcript still shows it and a Meta retry stays a no-op. Decided by
      // `ai_subscription_gate_whatsapp` from the signed sender number and the
      // emailed-code link — never by anything the sender typed. Fails closed:
      // a gate that could not be asked is a silent refusal.
      //
      // The single exception is linking this number to an account, in typed
      // text: a subscriber whose number is not linked yet has no other way
      // past the gate, and that flow reaches no model and no paid provider.
      // `gateAccountOnly` then ends the delivery right after the account flow.
      // Visionex Reader is bought on its own too. Until it can be downloaded, only
      // the owner is offered it. Read before the voice: «رمز القارئ» is this one's.
      if (
        (readerPlan(incoming.selection) ||
          (!incoming.media && (asksForReader(incoming.text) || asksForReaderCode(incoming.text)))) &&
        (readerOnSale() || isOwner(incoming.from, configuredOwner)) &&
        !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now()) &&
        token && phoneNumberId
      ) {
        const dest = { phoneNumberId, token, to: incoming.from };
        const preferred = existing?.preferred_language as string | null | undefined;
        const language = isSupportedLanguage(preferred) ? preferred : answerLanguage;
        const plan = readerPlan(incoming.selection);
        if (plan) {
          const { data } = await db.rpc("reader_request", { _wa_phone: incoming.from, _plan: plan });
          const filed = data as { status?: string; reference?: string } | null;
          if (filed?.reference) {
            await sendWhatsAppText({ ...dest, body: readerText(language, "received", { ref: filed.reference }) });
            if (filed.status === "new" && configuredOwner) {
              await sendTappable({ ...dest, to: configuredOwner }, ownerReaderRequest(filed.reference, incoming.from, plan));
            }
          }
        } else if (!incoming.selection && asksForReaderCode(incoming.text)) {
          // A new code, only to the number that bought (the sender is signed by Meta).
          const { data } = await db.rpc("reader_reissue", { _wa_phone: incoming.from });
          const again = data as { status?: string; code?: string } | null;
          await sendWhatsAppText({
            ...dest,
            body: again?.code
              ? readerText(language, "resent", { code: again.code, url: READER_URL })
              : readerText(language, "none"),
          });
        } else {
          await sendTappable(dest, readerOffer(language));
        }
        log("reader_sale", { outcome: incoming.selection ? "requested" : "offered" });
        continue;
      }

      // Visionex Voice is bought on its own, so anyone may ask, subscriber or not.
      if (
        (voicePlan(incoming.selection) || incoming.selection === VOICE_LOST_ID ||
          (!incoming.media && (asksForVoice(incoming.text) || asksForVoiceCode(incoming.text)))) &&
        !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now()) &&
        token && phoneNumberId
      ) {
        const dest = { phoneNumberId, token, to: incoming.from };
        const preferred = existing?.preferred_language as string | null | undefined;
        const language = isSupportedLanguage(preferred) ? preferred : answerLanguage;
        if (incoming.selection === VOICE_LOST_ID || (!incoming.selection && asksForVoiceCode(incoming.text))) {
          // A new code, only to the number that bought (the sender is signed by Meta).
          const { data } = await db.rpc("voice_reissue", { _wa_phone: incoming.from });
          const again = data as { status?: string; code?: string } | null;
          await sendWhatsAppText({
            ...dest,
            body: again?.code
              ? voiceText(language, "resent", { code: again.code, url: VOICE_URL })
              : voiceText(language, "none"),
          });
        } else if (voicePlan(incoming.selection)) {
          const plan = voicePlan(incoming.selection)!;
          const { data } = await db.rpc("voice_request", { _wa_phone: incoming.from, _plan: plan });
          const filed = data as { status?: string; reference?: string } | null;
          if (filed?.reference) {
            await sendWhatsAppText({ ...dest, body: voiceText(language, "received", { ref: filed.reference }) });
            if (filed.status === "new" && configuredOwner) {
              await sendTappable({ ...dest, to: configuredOwner }, ownerVoiceRequest(filed.reference, incoming.from, plan));
            }
          }
        } else {
          await sendTappable(dest, voiceOffer(language));
        }
        log("voice_sale", { outcome: incoming.selection ? "requested" : "offered" });
        continue;
      }

      stage = "subscription_gate";
      let gateAccountOnly = false;
      {
        const verdict = await requireActiveSubscription(db, { channel: "whatsapp", waPhone: incoming.from });
        if (!isAuthorized(verdict)) {
          const accountTurn = gateAllowsAccountTurn({
            text: incoming.text,
            hasMedia: !!incoming.media,
            hasLocation: !!incoming.location,
            hasSelection: !!incoming.selection,
            wantsVoice: voiceRequested,
            inAccountStep: isAccountStep(session.step),
            accountIntent: parseAccountIntent(incoming.text),
          });
          // Pinned across the sign-up: a name, an email or a code carries no
          // language, so the sender's earlier messages decide (see signupLanguage).
          const preferred = existing?.preferred_language as string | null | undefined;
          const gateLanguage = await signupLanguage(
            incoming.text,
            async () => {
              const { data } = await db
                .from("whatsapp_messages")
                .select("body")
                .eq("conversation_id", conversationId)
                .eq("direction", "inbound")
                .order("created_at", { ascending: false })
                .limit(8);
              return ((data ?? []) as { body: string | null }[]).map((r) => r.body);
            },
            isFieldValue(incoming.text) ? (isSupportedLanguage(preferred) ? preferred : "en") : answerLanguage,
          );
          // One reply per refused message, and at most five a day per sender
          // (chat_free_reply_allow): after that, nothing. Text sent directly,
          // not through `reply`: a voice note in would be answered by
          // synthesis, which is a paid provider.
          const sendPlain = async (body: string) => {
            await db.from("whatsapp_messages").insert({
              conversation_id: conversationId,
              direction: "outbound",
              body,
              kind: "reply",
              medium: replyMedium({ spokenInput: false, body }),
            });
            if (token && phoneNumberId) await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body });
          };
          const adviceAllowed = async () => {
            const { data } = await db.rpc("chat_free_reply_allow", { _channel: "whatsapp", _subject: incoming.from });
            return data === true;
          };
          let laneAnswered = false;
          const freeDeps: FreeServiceDeps = {
            db,
            subject: incoming.from,
            language: gateLanguage as Language,
            say: sendPlain,
            orderFiled: async (reference) => {
              await notifyOwnerOfOrder(db, { token, phoneNumberId }, reference);
            },
            signupOffer: () => signupOfferText(gateLanguage),
            sendMenu: async (menu) => {
              await sendTappable(delivery, menu);
            },
            adviceAllowed,
            cached: viaCache,
            localPlace: (name) => lookupLocalPlace(service(), name, gateLanguage as Language),
            sendSongPreview: async (url) => {
              const audio = await fetchAudio(url).catch(() => null);
              if (!audio || !token || !phoneNumberId) return;
              const delivered = await deliverAsset({
                phoneNumberId,
                token,
                to: incoming.from,
                asset: { bytes: audio.bytes, mimeType: audio.mimeType, fileName: "visionex-song" },
              });
              log("asset_delivery", { flow: "song", ...deliveryLogFields(delivered, "bytes", audio.mimeType) });
            },
          };
          // The free week's one montage of each kind. Only a real refusal, never
          // a silenced or human-owned number; it takes the studio's messages and
          // nothing else, and reaches no model (see whatsappMontageTrial.ts).
          if (
            token && phoneNumberId &&
            (verdict === "blocked_first_notice" || verdict === "blocked_silent") &&
            !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now())
          ) {
            try {
              const input: MontageInput | null = incoming.media
                ? { kind: "media", media: incoming.media }
                : isMontageTap(incoming.selection)
                ? { kind: "tap", id: incoming.selection as string }
                : incoming.selection || incoming.location
                ? null
                : { kind: "text", text: incoming.text ?? "" };
              const say = async (body: string) => {
                await db.from("whatsapp_messages").insert({
                  conversation_id: conversationId,
                  direction: "outbound",
                  body,
                  kind: "reply",
                  medium: replyMedium({ spokenInput: false, body }),
                });
                await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body });
              };
              const trialRpc = async (fn: string, args: Record<string, unknown>) => {
                const { data, error } = await db.rpc(fn, args);
                if (error) throw error;
                return (data ?? {}) as { status?: string; audio?: number; video?: number };
              };
              const taken = await runMontageTrialTurn(
                {
                  left: async () => {
                    const state = await trialRpc("montage_trial_state", { _wa_phone: incoming.from });
                    return state.status === "ok" ? { audio: state.audio ?? 0, video: state.video ?? 0 } : null;
                  },
                  take: async (feature) =>
                    (await trialRpc("trial_local_take", { _wa_phone: incoming.from, _feature: feature })).status === "ok",
                  release: async (feature) => {
                    await trialRpc("trial_local_release", { _wa_phone: incoming.from, _feature: feature });
                  },
                  items: montageItems,
                  keep: keepMontageFile,
                  save: async (draft) => {
                    session = draft
                      ? withPending(releaseFloor(session), {
                        operation: MONTAGE_OPERATION,
                        startedAt: new Date().toISOString(),
                        context: storedDraft(draft) as unknown as Json,
                      })
                      : releaseFloor(session);
                    await saveSession();
                  },
                  send: async (message) => {
                    await sendTappable(delivery, message);
                  },
                  say,
                  dailyLimit: MONTAGE_DAILY_LIMIT,
                  queue: async (draft, feature) => {
                    const { count, error: countError } = await db
                      .from("whatsapp_media_jobs")
                      .select("id", { count: "exact", head: true })
                      .eq("conversation_id", conversationId)
                      .eq("operation", "montage")
                      .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString());
                    // A count that could not be read renders nothing.
                    if (countError) return "failed";
                    if ((count ?? 0) >= MONTAGE_DAILY_LIMIT) return "limit";
                    const { error } = await db.from("whatsapp_media_jobs").insert({
                      conversation_id: conversationId,
                      wa_message_id: incoming.messageId,
                      operation: "montage",
                      target: draft.output ?? "mp3",
                      options: { ...montageJobOptions(draft), trial: feature },
                      source_media_id: draft.items![0].id,
                      language: draft.language ?? answerLanguage,
                      spoken_input: false,
                    });
                    if (error && error.code !== "23505") return "failed";
                    EdgeRuntime.waitUntil(drainOneMediaJob());
                    return "queued";
                  },
                  newDraftId: () => crypto.randomUUID(),
                },
                { draft: readMontageDraft(session.pending, Date.now()), input, language: answerLanguage },
              );
              if (taken) {
                log("trial_lane", { outcome: "montage" });
                continue;
              }
            } catch (e) {
              console.error("[whatsapp] montage trial failed:", describeError(e));
              log("feature_error", { node: "trial_lane" });
            }
          }
          // The free week's local lane: a photo's text, a QR or barcode, or an
          // Office document, read on Visionex's own server with no model, no
          // paid provider and no fallback to one, within a counted allowance the
          // sender is told about (see whatsappTrialLane.ts). It runs only after
          // the gate has refused, and never for a silenced or human-owned number.
          if (
            incoming.media && token && phoneNumberId &&
            (verdict === "blocked_first_notice" || verdict === "blocked_silent") &&
            !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now())
          ) {
            try {
              const media = incoming.media;
              const lane = await runTrialLane(
                {
                  rpc: (fn, args) => db.rpc(fn, args),
                  download: () => downloadMedia({ mediaId: media.id, kind: media.kind, token, trace: correlationId }),
                  // "This is the free, slower service", sent before the model runs.
                  notify: async (body) => {
                    await db.from("whatsapp_messages").insert({
                      conversation_id: conversationId,
                      direction: "outbound",
                      body,
                      kind: "reply",
                      medium: replyMedium({ spokenInput: false, body }),
                    });
                    await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body });
                  },
                },
                { waPhone: incoming.from, media, language: gateLanguage, describeEnabled: localDescribeEnabled() },
              );
              if (lane.handled && lane.reply) {
                laneAnswered = true;
                log("trial_lane", { outcome: lane.outcome ?? "handled" });
                await db.from("whatsapp_messages").insert({
                  conversation_id: conversationId,
                  direction: "outbound",
                  body: lane.reply,
                  kind: "reply",
                  medium: replyMedium({ spokenInput: false, body: lane.reply }),
                });
                await sendWhatsAppText({ phoneNumberId, token, to: incoming.from, body: lane.reply });
              }
            } catch (e) {
              console.error("[whatsapp] trial lane failed:", describeError(e));
              log("feature_error", { node: "trial_lane" });
            }
          }
          // Sign-up from this chat. Typed text only, never for a number a person
          // owns or an escalation silenced, and never a model or a paid provider:
          // the state machine is SQL plus one email. A sender the gate refused is
          // exactly who has no account yet, so this is where the offer lives.
          const signupOk = !incoming.media && !incoming.location && !incoming.selection && !voiceRequested &&
            !!(incoming.text ?? "").trim() &&
            // Only a real refusal. A gate that could not be asked ("unavailable") stays a silent refusal.
            (verdict === "blocked_first_notice" || verdict === "blocked_silent") &&
            !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now());
          if (signupOk) {
            try {
              const turn = await runChatSignupTurn(
                {
                  rpc: (fn, args) => db.rpc(fn, args),
                  secret: appSecret ?? "",
                  emailConfigured: !!Deno.env.get("RESEND_API_KEY"),
                  createUser: async ({ email, displayName }) => {
                    const secret = crypto.getRandomValues(new Uint8Array(24));
                    const { data, error } = await db.auth.admin.createUser({
                      email,
                      password: btoa(String.fromCharCode(...secret)),
                      email_confirm: true,
                      user_metadata: { display_name: displayName, signup_channel: "whatsapp" },
                    });
                    return error ? null : data.user?.id ?? null;
                  },
                },
                {
                  channel: "whatsapp",
                  subject: incoming.from,
                  text: incoming.text,
                  language: gateLanguage,
                  sendCode: (to, code) => sendLinkCodeEmail({ to, code, language: gateLanguage }),
                },
              );
              if (turn.handled && turn.reply) {
                log("chat_signup", { outcome: turn.outcome ?? "handled" });
                await sendPlain(turn.reply);
                if (turn.after) await turn.after();
                continue;
              }
              // A free service ("2 Beirut", "news"), each a few times a day.
              if (!accountTurn && await runFreeServiceTurn(freeDeps, incoming.text)) {
                log("free_service", { outcome: "handled" });
                continue;
              }
              // Not a sign-up message: a fixed, free answer that ends with the
              // plans and how to sign up here. No model, no speech, no search.
              if (!accountTurn) {
                if (await adviceAllowed()) {
                  // Remembers the last hour (what they like, who it is for) so the talk is sequential.
                  const free = await smartFreeReply((fn, args) => db.rpc(fn, args), "whatsapp", incoming.from, incoming.text, gateLanguage);
                  await sendAdviceWithMenu(
                    freeDeps,
                    free.topic === "fallback" && verdict === "blocked_first_notice" ? signupOfferText(gateLanguage) : free.body,
                  );
                  log("free_reply", { outcome: free.topic });
                }
              }
            } catch (e) {
              console.error("[whatsapp] chat sign-up failed:", describeError(e));
              log("feature_error", { node: "chat_signup" });
            }
          }
          // Whatever the free text answer above cannot take (a picture, a voice
          // note, a tap, a location) gets the subscription notice, on the same
          // five a day. A gate that could not be asked stays silent.
          if (
            !signupOk && !accountTurn && !laneAnswered &&
            (verdict === "blocked_first_notice" || verdict === "blocked_silent") &&
            !assistantIsSilenced(existing as Record<string, unknown> | null, Date.now())
          ) {
            // A tapped row of the free list is a free service, not a refusal.
            if (incoming.selection && await runFreeServiceTurn(freeDeps, null, incoming.selection)) {
              log("free_service", { outcome: "handled" });
            } else if (await adviceAllowed()) {
              await sendAdviceWithMenu(freeDeps, subscriptionRequiredNotice(gateLanguage));
            }
          }
          if (accountTurn) {
            gateAccountOnly = true;
            log("subscription_gate", { outcome: "account_only" });
          } else {
            log("subscription_gate", { outcome: verdict });
            continue;
          }
        }
      }

      // ── Abuse control ─────────────────────────────────────────────────
      //
      // Placed after the message is logged, so a throttled sender is still
      // recorded in the transcript and the team can see what was sent. Only
      // the model call and the reply are withheld. The owner is exempt on
      // purpose: commands carry their own separate limit above, and testing
      // the assistant as a customer means sending far more than sixty messages
      // an hour from one handset.
      if (!isNew && !isOwner(incoming.from, configuredOwner)) {
        stage = "rate_limit";
        const nowMs = Date.now();
        const [{ count: hourCount }, { count: minuteCount }, { data: recent }] = await Promise.all([
          db.from("whatsapp_messages").select("id", { count: "exact", head: true })
            .eq("conversation_id", conversationId).eq("direction", "inbound")
            .gte("created_at", new Date(nowMs - 3_600_000).toISOString()),
          db.from("whatsapp_messages").select("id", { count: "exact", head: true })
            .eq("conversation_id", conversationId).eq("direction", "inbound")
            .gte("created_at", new Date(nowMs - 60_000).toISOString()),
          db.from("whatsapp_messages").select("body")
            .eq("conversation_id", conversationId).eq("direction", "inbound")
            .order("created_at", { ascending: false }).limit(REPEAT_LIMIT),
        ]);

        // Only *text* can repeat in the sense this limit means.
        //
        // The rule exists to stop a client stuck in a resend loop, and genuine
        // redelivery is already a no-op via the unique `wa_message_id`. But an
        // attachment with no caption is logged by its kind, so three photos in
        // a row are three identical bodies — and three photos in a row is the
        // most ordinary thing a blind sender does here. Counting those silenced
        // exactly the person this assistant is for, for fifteen minutes.
        const repeatCount = incoming.text
          ? (recent ?? []).filter((row) => row.body === transcriptBody).length
          : 0;

        // The files of an open montage are left out of the burst count, and
        // only of that one; see `montageBurstAllowance`. Looked up only when
        // the minute is already over its limit.
        let uncounted = 0;
        if ((minuteCount ?? 0) > RATE_LIMIT_PER_MINUTE) {
          const { count: kept } = await db.from("whatsapp_montage_items")
            .select("wa_message_id", { count: "exact", head: true })
            .eq("conversation_id", conversationId)
            .gte("created_at", new Date(nowMs - 60_000).toISOString());
          const open = readMontageDraft(session.pending, nowMs);
          uncounted = montageBurstAllowance(
            kept ?? 0,
            Boolean(open && incoming.media && montageItemOf(open.stage, incoming.media)),
          );
        }

        const verdict = rateLimitDecision({
          now: nowMs,
          blockedUntil: existing?.blocked_until ? Date.parse(existing.blocked_until as string) : null,
          notifiedAt: existing?.rate_notified_at ? Date.parse(existing.rate_notified_at as string) : null,
          lastHourCount: hourCount ?? 0,
          lastMinuteCount: Math.max((minuteCount ?? 0) - uncounted, 0),
          repeatCount,
        });

        if (!verdict.allow) {
          console.error(
            `[whatsapp] throttled: reason=${verdict.reason} hour=${hourCount} minute=${minuteCount} repeat=${repeatCount}`,
          );
          await db
            .from("whatsapp_conversations")
            .update({
              blocked_until: new Date(nowMs + RATE_LIMIT_COOLDOWN_MS).toISOString(),
              rate_limit_hits: ((existing?.rate_limit_hits as number) ?? 0) + 1,
              ...(verdict.notify ? { rate_notified_at: new Date(nowMs).toISOString() } : {}),
            })
            .eq("id", conversationId);

          if (verdict.notify) await reply(rateLimitNotice(answerLanguage), "unsupported");
          continue;
        }
      }

      // ── First contact: which language, and who is this ────────────────
      //
      // A sender whose profile is not finished never reaches the navigation
      // engine. They are asked one thing at a time — the language first, in
      // English, because nothing yet knows what else to ask it in — and every
      // question is a message they can answer by tapping.
      //
      // Their phone number is not one of the questions. It arrived inside the
      // envelope Meta signed, it is what this row is keyed on, and asking
      // somebody to type the number they are texting from would let a typo
      // attach the profile to a different person.
      //
      // Established senders are not put through any of this: the migration
      // backfilled every row that already existed to `complete`, and a schema
      // this function is briefly ahead of resolves the same way.
      const onboardingState = profileReadable
        ? readOnboardingState(existing?.onboarding_status, !isNew)
        : "complete";

      /**
       * The language the onboarding questions are asked in.
       *
       * The stored choice, or English. Deliberately *not* detection: a language
       * is chosen by tapping a row, and reading it out of an Arabic-looking
       * greeting would pick Arabic for a Persian speaker who never asked for it.
       */
      const onboardingLanguage: SupportedLanguage =
        isSupportedLanguage(existing?.preferred_language as string | null)
          ? (existing?.preferred_language as SupportedLanguage)
          : "en";

      /** One prompt, performed. The builders are pure; this is the sending. */
      const offerPrompt = async (prompt: OnboardingPrompt, lang: SupportedLanguage) => {
        if (prompt.type === "text") {
          await reply(say(prompt.key, lang), "welcome");
        } else if (prompt.type === "question") {
          // A sentence with a way out under it. The numeric `0` never had one
          // that could be seen, which is most of why people got stuck in it.
          await sendQuestion(delivery, say(prompt.key, lang), lang, [
            { id: BACK_ID, title: say("back", lang) },
          ]);
        } else if (prompt.type === "language") {
          await sendLanguageMenu(delivery, prompt.page);
        } else if (prompt.type === "gender" || prompt.type === "country") {
          await sendProfileChoice(delivery, prompt.type, lang, incoming.from);
        } else {
          await sendMenu(ROOT_ID, lang);
        }
      };

      if (isOnboarding(onboardingState)) {
        stage = "onboarding";
        const onboardingMessage = { text: incoming.text, kind: engineMessageKind(incoming), selection: incoming.selection };
        const outcome = runOnboarding(
          onboardingMessage,
          {
            state: onboardingState,
            language: onboardingLanguage,
            phone: incoming.from,
            nowMs: Date.now(),
          },
        );

        // A state and a reason. Never the answer and never the field: this
        // repository is public and its CI logs are world-readable, so a log line
        // carrying somebody's date of birth carries it forever.
        log("onboarding", { state: outcome.state, reason: outcome.reason });

        // A question is not an answer. Somebody who writes "what is paracetamol"
        // — or "hi", or speaks, or sends a photo — instead of tapping a language
        // is here for the assistant, and re-asking the setup question at every
        // message they sent was the channel ignoring the thing they came for.
        // The setup yields: it is marked complete, nothing they sent is stored
        // as a profile field, and the message carries on below to be answered in
        // the language it was written in. Taps still drive the setup.
        if (onboardingYieldsTo(onboardingMessage, outcome)) {
          await db
            .from("whatsapp_conversations")
            .update({ onboarding_status: "complete" })
            .eq("id", conversationId);
          log("onboarding", { state: "complete", reason: "yielded_to_question" });
        } else {
          if (Object.keys(outcome.columns).length > 0) {
            await db
              .from("whatsapp_conversations")
              .update({ ...outcome.columns, profile_updated_at: new Date().toISOString() })
              .eq("id", conversationId);
          }

          // What a voice note gets while onboarding is still running, and the one
          // documented exception to "somebody who spoke is shown nothing". The
          // rule itself is `promptsForMedium`, which the suite drives directly.
          const prompts = promptsForMedium(outcome.prompts, spokenInput, isNew);
          for (const prompt of prompts) await offerPrompt(prompt, outcome.language);
          continue;
        }
      }

      // ── Changing the language afterwards ──────────────────────────────
      //
      // More → Language offers the same list, so the same ids have to mean the
      // same thing on this side of the gate as on the other. Handled here
      // rather than in the router because a language row is not a feature and
      // the catalog has no node for it — the router would rightly call it a row
      // this build no longer has.
      if (incoming.selection?.startsWith(LANGUAGE_ID_PREFIX)) {
        const page = parseLanguagePage(incoming.selection);
        if (page) {
          await sendLanguageMenu(delivery, page);
          continue;
        }
        const chosen = parseLanguageSelection(incoming.selection);
        if (chosen) {
          await db
            .from("whatsapp_conversations")
            .update({ preferred_language: chosen, language: chosen })
            .eq("id", conversationId);
          answerLanguage = chosen;
          parserLanguage = chosen === "ar" ? "ar" : "en";
          log("language_changed");
          // Said, then shown. The menu redrawn in the new language is the proof
          // for anybody who can see it; the sentence — itself in the new
          // language — is the proof for everybody else.
          await replyWith(false, say("languageSet", chosen), "reply");
          await sendMenu(ROOT_ID, chosen);
          continue;
        }
      }

      // ── Preferences ───────────────────────────────────────────────────
      //
      // WhatsApp has no settings screen, so the only way to offer a preference
      // is to notice someone asking for it. Confirmed out loud, never silently.
      /**
       * Act on a preference the sender just asked for, if they asked for one.
       *
       * Reached twice: once for typed text, and again below for a transcript.
       * The second call is the one that matters. Asking out loud — "ردّ عليّ
       * صوتياً" — is how this audience sets a preference at all, and the parse
       * ran only on `incoming.text`, which for a voice note is the caption, and
       * a voice note has no caption. So the request to be answered by voice was
       * answered as an ordinary question, the setting never changed, and every
       * reply after it arrived as text: the feature looked dead from the one
       * direction it was built for.
       */
      const applyPreferences = async (text: string): Promise<boolean> => {
        const requested = parsePreferenceRequest(text);
        if (!hasPreferenceChange(requested)) return false;

        // Everything except the voice mode. Asking to "always reply with
        // voice" cannot be honoured any more and must not be recorded as
        // though it had been: the medium of an answer is the medium of the
        // question now, and a column saying otherwise would be a promise the
        // sender never gets. What they asked for is explained instead.
        const { voice_mode: spokenRequest, ...stored } = requested;
        if (Object.keys(stored).length > 0) {
          await db.from("whatsapp_conversations").update(stored).eq("id", conversationId);
        }

        const nextLanguage = stored.preferred_language ?? detected;
        if (Object.keys(stored).length > 0) {
          await reply(
            preferenceConfirmation(
              nextLanguage,
              stored,
              LANGUAGE_ENDONYM[nextLanguage],
            ),
            "reply",
          );
        }
        if (spokenRequest) await reply(voiceModeExplainer(answerLanguage), "reply");
        return true;
      };

      // A caption is about the picture it arrived with, not an instruction
      // about how to answer, so an attachment's text is not read as one: "بدي
      // صوت" written under a photo is a question about that photo, and acting
      // on it here would swallow the photo entirely. A voice note's transcript
      // is read as one, further down, where the words actually exist.
      if (!incoming.media && incoming.text && await applyPreferences(incoming.text)) continue;

      // ── Attachments ───────────────────────────────────────────────────
      //
      // A voice note becomes text and is then answered like any other
      // question. Everything the assistant cannot yet read is acknowledged
      // rather than ignored, so the sender is never left wondering.
      let questionText = incoming.text;

      /**
       * Whether a person now owns this conversation.
       *
       * The triage section makes this same check, but far below — after every
       * capability added here. A forecast or a product list arriving in the
       * middle of a conversation with a human is exactly the two-voices
       * confusion that check exists to prevent, so the new paths honour it at
       * their own entry points. Anything that falls through still meets the
       * original check downstream, which is why they need no reply of their own.
       */
      // Cast the way `readSession` above is: the generated types for this
      // client are stale, so every read of a column on this row goes through
      // the same shape rather than growing a second story about it.
      //
      // `personOwnsConversation`, not `assistantIsSilenced`: the thirty-odd
      // gates below are features, and a feature that reads a view has no reason
      // to go dark because a model provider was unreachable. Somebody tapping
      // *Watch TV* during an outage was getting nothing at all — not the
      // channel list, not an apology, not even the menu they tapped it from.
      const humanOwnsThis = personOwnsConversation(existing as Record<string, unknown> | null, Date.now());

      /**
       * Whether a feature may answer at all, by catalog id.
       *
       * The menu path already asks this — the engine refuses a number whose
       * node is off. This is the other door: the words. Somebody who knows to
       * type «الطقس» would otherwise reach the weather while the weather is
       * switched off, and a flag with a way around it is not a flag. Both
       * doors now ask the same function about the same id.
       *
       * ── Why it is declared here and not where it is mostly used ──────────
       *
       * It was declared beside the capability parsers, five hundred lines below
       * the attachment branches that also call it — and a `const` read before
       * its declaration is a `ReferenceError`, not an undefined. So every
       * message carrying a file threw before it could be transcribed, read or
       * converted, was caught by the block at the bottom, and was answered with
       * nothing at all. Voice notes on 2026-09-06 were how it was noticed;
       * images and documents had the same fault at the same time.
       *
       * It closes over `configVerified` and `disabled`, which are settled
       * before this message was even claimed, so moving it up changes nothing
       * about what it answers.
       */
      const featureOn = (id: string) => configVerified && isAvailable(nodeById(id), disabled);

      // ── What this number may spend today ──────────────────────────────
      //
      // Looked up lazily, and once. A sender pressing menu numbers, asking
      // where they are or reading the news never touches the billing tables at
      // all — those paths cost nothing, so charging a database round trip for
      // them would be the only cost they have.
      //
      // `whatsapp_entitlements` returns the allowance and deliberately not the
      // identity: this handler needs to know what somebody may do, never who
      // they are.
      let entitlementCache: Entitlement | null = null;
      const entitlement = async (): Promise<Entitlement> => {
        if (entitlementCache) return entitlementCache;
        try {
          const { data, error } = await db.rpc("whatsapp_entitlements", { _wa_phone: incoming.from });
          entitlementCache = error ? UNKNOWN_ENTITLEMENT : readEntitlement(data);
          // `describeError`, never the raw text: a database error quotes the
          // statement, and the statement carries the sender's phone number.
          if (error) console.error("[whatsapp] entitlement lookup failed:", describeError(error));
        } catch (e) {
          console.error("[whatsapp] entitlement lookup threw:", describeError(e));
          entitlementCache = UNKNOWN_ENTITLEMENT;
        }
        return entitlementCache;
      };

      /**
       * May this delivery spend one paid operation?
       *
       * Answers the sender when it may not, so no caller has to remember to.
       * A lookup that fails allows the work: an assistant that goes quiet
       * because a billing table was briefly unreachable has turned a billing
       * problem into an outage, and this audience cannot tell those apart.
       */
      const maySpend = async (): Promise<boolean> => {
        const allowance = await entitlement();
        if (allowance.allowed) return true;
        log("plan_limit", { outcome: "refused" });
        await reply(planLimitNotice(answerLanguage, allowance), "unsupported");
        return false;
      };

      /**
       * Record one, after it succeeded.
       *
       * Never before. A transcription that failed, a picture the model could
       * not read, an answer that never arrived — none of them is something a
       * person should have paid for. Awaited rather than fired and forgotten
       * so the count is right when the next message arrives seconds later.
       */
      const spent = async (kind: MeteredKind): Promise<void> => {
        try {
          await db.rpc("whatsapp_meter", { _wa_phone: incoming.from, _kind: kind });
          if (entitlementCache && entitlementCache.remaining > 0) {
            entitlementCache = {
              ...entitlementCache,
              usedToday: entitlementCache.usedToday + 1,
              remaining: entitlementCache.remaining - 1,
            };
          }
        } catch (e) {
          // Losing a tally is not worth losing the answer that was already sent.
          console.error("[whatsapp] metering failed:", describeError(e));
        }
      };

      // ── A tapped voice ────────────────────────────────────────────────
      //
      // The row id carries a slot, never an id of any kind: see
      // `whatsappVoiceChoice.ts`. The RPC re-derives the same ordering and
      // returns the name it actually selected, so a list that shifted between
      // being sent and being tapped — because a voice was revoked in between —
      // is refused rather than silently selecting its neighbour.
      if (!humanOwnsThis && incoming.selection) {
        const slot = readVoiceRowId(incoming.selection);
        if (slot !== null) {
          const { data: outcome, error: pickError } = await db
            .rpc("whatsapp_select_voice", { _wa_phone: incoming.from, _slot: slot });
          const picked = outcome as { ok?: boolean; name?: string | null; reason?: string } | null;

          if (pickError || !picked?.ok) {
            // 'not_linked' and 'unavailable' are told apart, because only one of
            // them is something the sender can act on.
            if (pickError) console.error("[whatsapp] voice selection failed:", describeError(pickError));
            log("voice_choice", { outcome: picked?.reason ?? "error" });
            await reply(
              picked?.reason === "not_linked"
                ? voiceNeedsAccountNotice(answerLanguage)
                : voiceGoneNotice(answerLanguage),
              "reply",
            );
            continue;
          }

          // Named, so the confirmation is about a voice and not about a row.
          log("voice_choice", { outcome: picked.name ? "selected" : "default" });
          await reply(voiceSelectedNotice(picked.name ?? null, answerLanguage), "reply");
          continue;
        }
      }

      // ── A tapped kind of game, or a tapped game ───────────────────────
      //
      // Handled here for the reason a headline and a service row are: the
      // catalog has no node for a game, so the router would rightly call one of
      // these a row this build no longer has.
      //
      // Nothing is looked up in a database. The Arcade catalogue is a build
      // artefact compiled into the function, so a row naming a game this
      // deployment does not have is a row from an older deployment — answered
      // by showing the kinds of game again rather than by an apology that
      // explains a release process to somebody who wanted to play chess.
      if (!humanOwnsThis && incoming.selection?.startsWith(CATEGORY_LIST_PREFIX)) {
        const page = parseCategoryListSelection(incoming.selection) ?? 0;
        log("games", { outcome: "categories" });
        await sendGameCategories(delivery, page, answerLanguage);
        continue;
      }

      if (!humanOwnsThis && incoming.selection?.startsWith(CATEGORY_ID_PREFIX)) {
        const picked = parseCategorySelection(incoming.selection);
        const category = picked ? categoryById(picked.category) : null;
        if (!category) {
          log("games", { outcome: "stale" });
          await sendGameCategories(delivery, 0, answerLanguage);
          continue;
        }
        log("games", { outcome: "category" });
        await sendGamesInCategory(delivery, category, picked!.page, answerLanguage);
        continue;
      }

      if (!humanOwnsThis && incoming.selection?.startsWith(GAME_ID_PREFIX)) {
        const slug = parseGameSelection(incoming.selection);
        const game = slug ? gameBySlug(slug) : null;
        if (!game) {
          log("games", { outcome: "stale" });
          await replyWith(false, say("gamesNone", answerLanguage).replace("{url}", ARCADE_URL), "reply");
          await sendGameCategories(delivery, 0, answerLanguage);
          continue;
        }
        // The link that starts the game, not the Arcade index: somebody who has
        // just chosen from a list should not be handed another list.
        log("games", { outcome: "game" });
        await reply(formatGame({ game, language: answerLanguage }), "reply");
        continue;
      }

      // ── A tapped area, or a tapped service ────────────────────────────
      //
      // Handled here for the reason a headline and a language row are: the
      // catalog has no node for a service, so the router would rightly call
      // one of these a row this build no longer has.
      //
      // Nothing is looked up in a database. The catalogue is a build artefact
      // compiled into the function, so a row that named a service the current
      // deployment does not have is a row from an older deployment — answered
      // by showing the areas again rather than by an apology that explains a
      // release process to somebody who asked about a lawyer.
      if (!humanOwnsThis && incoming.selection?.startsWith(HUB_ID_PREFIX)) {
        const picked = parseHubSelection(incoming.selection);
        if (!picked) {
          log("services", { outcome: "bad_hub_row" });
          await sendServiceHubs(delivery, answerLanguage);
          continue;
        }
        // The page number is not logged. It would be harmless, but the field
        // allowlist is a privacy boundary and widening one to record which
        // page of a menu somebody was on is not a trade worth making.
        log("services", { outcome: "hub" });
        await sendServicesInHub(delivery, picked.hub, picked.page, answerLanguage);
        continue;
      }

      if (!humanOwnsThis && incoming.selection?.startsWith(SERVICE_ID_PREFIX)) {
        const slug = parseServiceSelection(incoming.selection);
        const service = slug ? serviceById(slug) : null;
        if (!service) {
          log("services", { outcome: "stale" });
          await replyWith(false, say("servicesNone", answerLanguage).replace("{url}", SERVICES_URL), "reply");
          await sendServiceHubs(delivery, answerLanguage);
          continue;
        }
        log("services", { outcome: "service" });
        await reply(formatService({ service, language: answerLanguage }), "reply");
        continue;
      }

      // ── VisionTV: a tapped category, and a tapped channel ─────────────
      //
      // Two rows, two steps of one act. Handled here with the other row ids
      // rather than in the TV block below, for the reason the services rows
      // give: the catalog has no node for a category, so the router would
      // rightly call one a row this build no longer has.
      //
      // Nothing is remembered between them. A list outlives the delivery that
      // sent it — somebody opens WhatsApp an hour later and taps — so the row
      // carries the slug and the page, and both are looked up again. That
      // survives a restart, where a session does not.

      /** The categories, read and sent. Also the answer to a row gone stale. */
      const showTvCategories = async (): Promise<boolean> => {
        const { data, error } = await db
          .from("tv_categories")
          .select("id, slug, name, name_ar")
          .order("sort_order", { ascending: true });
        if (error) {
          console.error("[whatsapp] tv categories failed:", describeError(error));
          log("tv", { outcome: "unavailable" });
          await reply(tvUnavailableNotice(answerLanguage), "unsupported");
          return false;
        }
        const categories = readCategories(data);
        if (categories.length === 0) {
          log("tv", { outcome: "empty", count: 0 });
          await reply(noChannelsNotice(answerLanguage), "unsupported");
          return false;
        }
        log("tv", { outcome: "categories", count: categories.length });
        await sendTvCategories(delivery, categories, answerLanguage);
        return true;
      };

      if (!humanOwnsThis && incoming.selection?.startsWith(TV_CATEGORY_ID_PREFIX)) {
        const picked = parseTvCategorySelection(incoming.selection);
        try {
          const { data: categoryRows } = picked
            ? await db
              .from("tv_categories")
              .select("id, slug, name, name_ar")
              .eq("slug", picked.category)
              .limit(1)
            : { data: null };
          const category = readCategories(categoryRows)[0] ?? null;
          if (!picked || !category) {
            log("tv", { outcome: "stale" });
            await reply(say("tvStale", answerLanguage), "reply");
            await showTvCategories();
            continue;
          }

          const { data: rows, error } = await db
            .from("tv_channels_public")
            .select("id, name, name_ar, description, description_ar, language, country, quality, is_featured")
            .eq("category_id", category.id)
            .order("is_featured", { ascending: false })
            .order("sort_order", { ascending: true })
            .limit(200);
          if (error) throw error;

          // The same guard the search below carries. A row with a stream
          // column means the query has been pointed at the table, and the
          // honest answer then is no channels rather than a leak.
          const safe = Array.isArray(rows) ? rows.filter((row) => !carriesStream(row)) : rows;
          const channels = readChannels(safe);
          if (channels.length === 0) {
            log("tv", { outcome: "empty", count: 0 });
            await reply(noChannelsNotice(answerLanguage), "unsupported");
            continue;
          }

          // The page number is not logged. It would be harmless, but the field
          // allowlist is a privacy boundary and widening one to record which
          // page of a menu somebody was on is not a trade worth making.
          const current = channelPage(channels, picked.page);
          log("tv", { outcome: "listed", count: current.channels.length });
          await sendTvChannels(delivery, {
            category,
            channels: current.channels,
            page: current.page,
            hasMore: current.hasMore,
            language: answerLanguage,
          });
          continue;
        } catch (e) {
          console.error("[whatsapp] tv category failed:", describeError(e));
          log("tv", { outcome: "unavailable" });
          await reply(tvUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }
      }

      if (!humanOwnsThis && incoming.selection?.startsWith(TV_CHANNEL_ID_PREFIX)) {
        const channelId = parseTvChannelSelection(incoming.selection);
        try {
          const { data: rows, error } = channelId
            ? await db
              .from("tv_channels_public")
              .select("id, name, name_ar, description, description_ar, language, country, quality, is_featured")
              .eq("id", channelId)
              .limit(1)
            : { data: null, error: null };
          if (error) throw error;

          const safe = Array.isArray(rows) ? rows.filter((row) => !carriesStream(row)) : rows;
          const channel = readChannels(safe)[0] ?? null;
          if (!channel) {
            log("tv", { outcome: "stale" });
            await reply(say("tvStale", answerLanguage), "reply");
            await showTvCategories();
            continue;
          }
          log("tv", { outcome: "channel" });
          await reply(formatChannel({ channel, language: answerLanguage }), "reply");
          continue;
        } catch (e) {
          console.error("[whatsapp] tv channel failed:", describeError(e));
          log("tv", { outcome: "unavailable" });
          await reply(tvUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }
      }

      // ── A tapped headline ─────────────────────────────────────────────
      //
      // Handled here for the same reason a language row is: the catalog has no
      // node for an article, so the router would rightly call it a row this
      // build no longer has. The id is checked against the table rather than
      // against a list this conversation remembers — an article that has been
      // unpublished since the list was sent has to fail as "not there any
      // more", and only the table knows that.
      if (!humanOwnsThis && incoming.selection?.startsWith(NEWS_ID_PREFIX)) {
        const articleId = parseNewsSelection(incoming.selection);
        const { data: row, error } = articleId
          ? await db
            .from("news_articles")
            .select("id, title, description, category, published_at, translations")
            .eq("id", articleId)
            .eq("published", true)
            .maybeSingle()
          : { data: null, error: null };

        if (error) {
          console.error("[whatsapp] news article lookup failed:", describeError(error));
          log("news", { outcome: "unavailable" });
          await reply(say("newsUnavailable", answerLanguage).replace("{url}", NEWS_URL), "unsupported");
          continue;
        }

        const [article] = await localizeNews(readArticles(row ? [row] : []));
        if (!article) {
          // Stale or unknown: say so once, then show what is actually there.
          log("news", { outcome: "stale" });
          await showNews({ note: say("newsStale", answerLanguage) });
          continue;
        }

        log("news", { outcome: "article" });
        await reply(formatArticle({ article, language: answerLanguage }), "reply");
        continue;
      }

      // ── A story from the list ─────────────────────────────────────────
      //
      // The row carries the slug and the story is read again rather than
      // remembered: a list outlives the delivery that sent it, and a story
      // unpublished since it was sent has to fail as "not there any more"
      // rather than be told from a copy this conversation kept. Only the table
      // knows which of those it is.
      if (!humanOwnsThis && incoming.selection?.startsWith(KIDS_ID_PREFIX)) {
        // Written out rather than through `featureOn`, which is declared
        // further down for the parsers: a row that was sent before the flag
        // was turned is exactly the case a flag has to survive, so the check
        // belongs here and not three hundred lines later.
        if (!configVerified || !isAvailable(nodeById("kids"), disabled)) {
          await reply(say("disabled", answerLanguage), "unsupported");
          continue;
        }
        const slug = parseKidsSelection(incoming.selection);
        const { data: storyRow, error: storyError } = slug
          ? await db
            .from("kids_stories")
            .select("id, slug, title, subtitle, age_group, language")
            .eq("slug", slug)
            .eq("status", "published")
            .maybeSingle()
          : { data: null, error: null };

        if (storyError) {
          console.error("[whatsapp] kids story lookup failed:", describeError(storyError));
          log("kids", { outcome: "unavailable" });
          await reply(say("kidsUnavailable", answerLanguage).replace("{url}", KIDS_URL), "unsupported");
          continue;
        }

        const [story] = readStories(storyRow ? [storyRow] : []);
        const { data: pageRows, error: pagesError } = story
          ? await db
            .from("kids_story_pages")
            .select("page_number, text_content")
            .eq("story_id", (storyRow as { id: string }).id)
            .order("page_number", { ascending: true })
          : { data: null, error: null };

        if (pagesError) {
          console.error("[whatsapp] kids story pages lookup failed:", describeError(pagesError));
          log("kids", { outcome: "unavailable" });
          await reply(say("kidsUnavailable", answerLanguage).replace("{url}", KIDS_URL), "unsupported");
          continue;
        }

        const pages = readPages(pageRows);
        if (!story || pages.length === 0) {
          // Unpublished since the list went out, or a story whose text is not
          // in pages at all. Said once, then the list that is actually there.
          log("kids", { outcome: "stale" });
          await showStories({ note: say("kidsStale", answerLanguage) });
          continue;
        }

        log("kids", { outcome: "story", parts: pages.length });
        await reply(formatStory({ story, pages, language: answerLanguage }), "reply");
        continue;
      }

      // ── A song from the list ──────────────────────────────────────────
      //
      // The row carries Apple's track id and the track is fetched again rather
      // than remembered. A list outlives the delivery that sent it — somebody
      // opens WhatsApp an hour later and taps a row — and a stateless id
      // survives that, and a restart, where anything held in the session does
      // not.
      if (!humanOwnsThis && incoming.selection?.startsWith(SONG_ID_PREFIX)) {
        const trackId = parseSongSelection(incoming.selection);
        try {
          const song = trackId ? await lookupSong(trackId) : null;
          if (!song) {
            log("songs", { outcome: "stale" });
            await reply(say("songNone", answerLanguage), "unsupported");
            continue;
          }
          await deliverSong(song);
          continue;
        } catch (e) {
          console.error("[whatsapp] song lookup failed:", describeError(e));
          log("songs", { outcome: "unavailable" });
          await reply(say("songUnavailable", answerLanguage), "unsupported");
          continue;
        }
      }

      // ── A shared pin ──────────────────────────────────────────────────
      //
      // Answered before the attachment block because a location carries no
      // media id — there is nothing to download — and answered at all because
      // the alternative, which is what shipped before this, was to tell
      // somebody who had just said precisely where they were standing that
      // their message could not be read.
      //
      // The coordinates are also kept, briefly, so the next question does not
      // need a second pin. See the six-hour ceiling in `whatsappLocation.ts`
      // and the erasure job in the migration.
      if (incoming.location) {
        // The pin is already in the transcript, where the person handling
        // the conversation can see it. A second voice answering it is not help.
        if (humanOwnsThis) continue;
        const { latitude, longitude } = incoming.location;
        if (!isUsableCoordinate(latitude, longitude)) {
          await reply(unsupportedTypeNotice(answerLanguage, "location"), "unsupported");
          continue;
        }

        const place = await viaCache(
          reverseKey(latitude, longitude, answerLanguage),
          "reverse",
          // The outside services name the district, which is what a pin is for.
          // The local city index is the last resort, so "the map service isn't
          // responding" is no longer the whole answer.
          async () => (await reverseGeocode(latitude, longitude, answerLanguage, { relay: reverseViaProcessor }))
            ?? nearestLocalCity(service(), latitude, longitude, answerLanguage),
        );

        // No name is not no answer.
        //
        // Every map service refusing at once used to end the conversation here
        // — and end it having thrown the pin away, so "what's the weather"
        // afterwards was told to share a location it had already been given.
        // The coordinates are exact whether or not anybody can put a word to
        // them, and they are what the next six hours of questions run on, so
        // they are kept regardless and the reply is built from whatever is
        // known: the name the sender's own phone attached, else the numbers.
        // `formatWhereYouAre` already says "somewhere I can't name" for the
        // case where that is all there is, in all twenty languages.
        const named: PlaceDescription = place
          ?? { locality: null, city: null, region: null, country: null };

        const label = placeLabel(named, incoming.location.name ?? incoming.location.address, answerLanguage);
        await db
          .from("whatsapp_conversations")
          .update({
            last_latitude: latitude,
            last_longitude: longitude,
            last_place: label || null,
            last_location_at: new Date().toISOString(),
          })
          .eq("id", conversationId);

        // One message, with the next questions attached to it.
        //
        // This used to be two: where you are, and then the weather, sent
        // whether or not anybody wanted the weather. Two messages is two
        // notifications and two things to swipe past, and for somebody
        // listening it is a forecast read out before the sentence they were
        // actually waiting for. Anything else they might want — what's around
        // them, a different question entirely — they had to know the words for
        // and type.
        //
        // Now the answer arrives once and the choices travel with it. The rows
        // carry catalog ids, and a tap arrives as that id *and* as the row's
        // own title, so `services.weather` lands in exactly the branch a typed
        // "الطقس" lands in. Nothing below had to learn a new route.
        const answer = [
          formatWhereYouAre({
            language: answerLanguage,
            place: named,
            pinName: incoming.location.name,
            pinAddress: incoming.location.address,
            latitude,
            longitude,
          }),
          "",
          // Still the hint, and not decoration: a voice sender is read this
          // message rather than shown it, and saying one of these is how they
          // choose. The router resolves a row's title exactly as it resolves a
          // tap on it.
          nearbyHint(answerLanguage),
        ].join("\n");

        const choices = locationMessage({
          language: answerLanguage,
          place: answer,
          title: shortPlaceLabel(named, incoming.location.name) || label,
          disabled,
        });

        // Every follow-up switched off leaves nothing to choose between, and a
        // message with an empty list under it is worse than the plain answer.
        if (choices) {
          const shown = await sendChoices(choices, "reply");
          log("location_pin", { medium: shown.medium, sent: shown.sent });
        } else {
          await reply(answer, "reply");
        }
        continue;
      }

      // ── The montage studio ────────────────────────────────────────────
      //
      // Ahead of the attachment branches, because while a montage is being put
      // together a voice note is the recitation and not a question. Anything
      // that does not answer the current step falls through untouched. Like a
      // conversion it sits above `maySpend()`: the render is ffmpeg on our own
      // server, limited by a daily count instead.
      /** The files of one montage, in the order they were sent. */
      /**
       * Describe the pictures and videos, one at a time to the model, and charge
       * one operation for each description obtained. Each picture is checked and
       * stripped exactly as a photograph sent on its own would be.
       */
      const describeMontage = async (draft: MontageDraft): Promise<void> => {
        const clips = sentClips(draft.items ?? []);
        const allowance = await entitlement();
        const allowed = allowance.remaining < 0 ? clips.length : Math.min(clips.length, allowance.remaining);
        const languageName = LANGUAGE_ENDONYM[answerLanguage];
        const results = await describeClips(clips, allowed, {
          ...picturePorts(
            {
              download: async (clip) =>
                token ? await downloadMedia({ mediaId: clip.id, kind: clip.kind, token, trace: correlationId }) : { ok: false },
              frames: (bytes) => videoSheetLocally({ bytes }),
              normalise: normaliseImage,
              inspect: inspectImage,
              understand: understandImage,
            },
            languageName,
            montageDescribePrompt(languageName),
          ),
          charge: (kind) => spent(kind),
        });
        // Counts only: what is in somebody's pictures never reaches a log.
        log("media_job", {
          outcome: "described",
          target: "montage",
          parts: results.filter((r) => r.text).length,
          candidates: results.length,
        });
        // Not after the sender has left this montage.
        const { data: held } = await db
          .from("whatsapp_conversations")
          .select("pending_operation")
          .eq("id", conversationId)
          .maybeSingle();
        const now = readMontageDraft(held?.pending_operation as Parameters<typeof readMontageDraft>[0], Date.now());
        if (now?.draftId !== draft.draftId) return;
        await replyWith(false, montageDescriptions(results, answerLanguage), "reply");
        if (now.stage === "order") {
          await sendTappable(delivery, montagePrompt("order", answerLanguage, undefined, { ...now, items: draft.items }));
        }
      };

      const playAudiobookStep = async (step: AudiobookStep): Promise<void> => {
        if (step.queue) {
          if (!isOwner(incoming.from, configuredOwner)) {
            // Montages and audiobooks are one studio and one daily count.
            const { count } = await db
              .from("whatsapp_media_jobs")
              .select("id", { count: "exact", head: true })
              .eq("conversation_id", conversationId)
              .eq("operation", "montage")
              .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString());
            if ((count ?? 0) >= MONTAGE_DAILY_LIMIT) {
              log("media_job", { outcome: "limit", target: "audiobook" });
              await replyWith(false, audiobookSay("limit", answerLanguage).replace("{limit}", String(MONTAGE_DAILY_LIMIT)), "unsupported");
              return;
            }
          }
          const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
            conversation_id: conversationId,
            wa_message_id: incoming.messageId,
            ...audiobookJob(step.queue),
            language: answerLanguage,
            spoken_input: false,
          });
          if (queueError && queueError.code !== "23505") {
            console.error("[whatsapp] could not queue an audiobook:", describeError(queueError));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            return;
          }
        }

        // Saved before anything is sent, so the next message meets the new step.
        session = step.draft
          ? withPending(releaseFloor(session), {
            operation: AUDIOBOOK_OPERATION,
            startedAt: new Date().toISOString(),
            context: step.draft as unknown as Json,
          })
          : releaseFloor(session);
        await saveSession();

        if (step.queue) {
          await replyWith(false, audiobookSay(step.queue.voice === "natural" ? "naturalQueued" : "queued", answerLanguage), "reply");
          log("media_job", { outcome: "queued", target: "audiobook", kind: step.queue.source ? "document" : "text" });
          EdgeRuntime.waitUntil(drainOneMediaJob());
        } else if (step.message) {
          await sendTappable(delivery, step.message);
        } else if (step.note) {
          await replyWith(false, step.note, "reply");
        }
      };

      const playMontageStep = async (step: MontageStep): Promise<void> => {
        const hold = (context: Json) =>
          withPending(releaseFloor(session), {
            operation: MONTAGE_OPERATION,
            startedAt: new Date().toISOString(),
            context,
          });

        if (step.render) {
          if (!isOwner(incoming.from, configuredOwner)) {
            const { count } = await db
              .from("whatsapp_media_jobs")
              .select("id", { count: "exact", head: true })
              .eq("conversation_id", conversationId)
              .eq("operation", "montage")
              .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString());
            if ((count ?? 0) >= MONTAGE_DAILY_LIMIT) {
              log("media_job", { outcome: "limit", target: "montage" });
              await replyWith(false, montageSay("limit", answerLanguage).replace("{limit}", String(MONTAGE_DAILY_LIMIT)), "unsupported");
              return;
            }
          }
          const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
            conversation_id: conversationId,
            wa_message_id: incoming.messageId,
            operation: "montage",
            target: step.render.output ?? "mp3",
            options: montageJobOptions(step.render),
            source_media_id: step.render.items![0].id,
            language: answerLanguage,
            spoken_input: false,
          });
          if (queueError && queueError.code !== "23505") {
            console.error("[whatsapp] could not queue a montage:", describeError(queueError));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            return;
          }
        }

        // Saved before anything is sent, so the next message meets the new step.
        session = step.draft ? hold(storedDraft(step.draft) as unknown as Json) : releaseFloor(session);
        await saveSession();

        if (step.describe === "ask" && step.draft) {
          // Asked before anything is spent: how many, and how far today goes.
          // Nothing is paid for here, so a used-up day is only told.
          const allowance = await entitlement();
          if (!allowance.allowed) await reply(planLimitNotice(answerLanguage, allowance), "unsupported");
          else await sendTappable(delivery, montageDescribeAsk(step.draft, allowance.remaining, answerLanguage));
        } else if (step.describe === "run" && step.draft) {
          if (!(await maySpend())) return;
          await replyWith(false, montageSay("describing", answerLanguage), "reply");
          const draft = step.draft;
          EdgeRuntime.waitUntil(
            describeMontage(draft).catch((error) =>
              console.error("[whatsapp] could not describe a montage:", describeError(error))
            ),
          );
        } else if (step.render) {
          await replyWith(false, montageSay("queued", answerLanguage), "reply");
          log("media_job", { outcome: "queued", target: "montage", kind: step.render.output ?? "mp3" });
          EdgeRuntime.waitUntil(drainOneMediaJob());
        } else if (step.message) {
          await sendTappable(delivery, step.message);
        } else if (step.note) {
          await replyWith(false, step.note, "reply");
        }
      };

      if (!humanOwnsThis && featureOn("listen.montage")) {
        const draft = readMontageDraft(session.pending, Date.now());
        const input: MontageInput | null = incoming.media
          ? { kind: "media", media: incoming.media }
          : isMontageTap(incoming.selection)
          ? { kind: "tap", id: incoming.selection as string }
          : incoming.selection || incoming.location
          ? null
          : { kind: "text", text: questionText };
        if (!draft && input?.kind === "tap") {
          await replyWith(false, montageSay("expired", answerLanguage), "unsupported");
          continue;
        }
        const step = draft && input
          ? advanceMontage({ ...draft, items: await montageItems(draft.draftId) }, input, answerLanguage)
          : null;
        if (step?.collect && step.draft) {
          stage = "montage";
          await keepMontageFile({ ...step.draft }, step.collect);
          continue;
        }
        if (step) {
          stage = "montage";
          await playMontageStep(step);
          continue;
        }
      }

      // ── The audiobook ─────────────────────────────────────────────────
      //
      // Two questions and a file. Above the attachment branches for the
      // montage's reason: while this is open, a document is what to read.
      if (!humanOwnsThis && featureOn("listen.audiobook")) {
        const draft = readAudiobookDraft(session.pending, Date.now());
        const input: AudiobookInput | null = incoming.media
          ? { kind: "media", media: incoming.media }
          : isAudiobookTap(incoming.selection)
          ? { kind: "tap", id: incoming.selection as string }
          : incoming.selection || incoming.location
          ? null
          : { kind: "text", text: questionText };
        if (!draft && input?.kind === "tap") {
          await replyWith(false, audiobookSay("expired", answerLanguage), "unsupported");
          continue;
        }
        const step = draft && input ? advanceAudiobook(draft, input, answerLanguage) : null;
        if (step) {
          stage = "audiobook";
          await playAudiobookStep(step);
          continue;
        }
      }

      if (incoming.media) {
        stage = "media";
        if (!token) {
          await reply(unsupportedTypeNotice(answerLanguage, incoming.media.kind), "unsupported");
          continue;
        }

        // ── Converting it, which costs nothing ────────────────────────────
        //
        // Above the spend gate on purpose. Everything below this calls a paid
        // provider; this calls ffmpeg on a box Visionex already rents, so
        // refusing it because an allowance ran out would be charging somebody
        // for a service that has no bill.
        //
        // Only when a format was actually named. A voice note with no caption
        // is still transcribed exactly as before — diverting every audio file
        // to a conversion menu would take away the thing this channel is
        // mostly used for in order to advertise the thing it has just gained.
        const convertKind = incoming.media.kind === "audio"
          ? "audio" as const
          : incoming.media.kind === "video"
          ? "video" as const
          // A picture too, now that the same ffmpeg converts one. Still only
          // when a format was named: an image with no caption goes on being
          // described, which is what this channel is mostly asked for.
          : incoming.media.kind === "image"
          ? "image" as const
          : null;
        // `assistantOwnsInput(session.feature)` rather than `aiFocused`: that
        // const is declared with the capability parsers below, and reading it
        // here threw a `ReferenceError` before any file could be converted.
        // The expression is the one it is assigned, asked at the moment this
        // branch runs — which is what this line meant all along.
        const convertAsk = convertKind && !humanOwnsThis &&
            !assistantOwnsInput(session.feature) && featureOn("services.convert")
          ? parseConvertRequest({ text: incoming.text ?? "", sourceKind: convertKind })
          : null;

        // A document too: PDF to Word and back, Word or Excel or PowerPoint to
        // PDF. Same rule as the media above — only when a format was named, so
        // a PDF sent to be read or translated is read or translated exactly as
        // before — and the same queue, with the source format riding in the
        // job's options for the document engine.
        const docSource = incoming.media.kind === "document"
          ? docSourceFormat({ mimeType: incoming.media.mimeType, filename: incoming.media.filename })
          : null;
        // Remembered so a conversion asked for in the next message — the usual
        // order: send, read the summary, then "to Word" — finds the file.
        if (docSource) {
          const { error: rememberError } = await db.from("whatsapp_recent_documents").upsert({
            conversation_id: conversationId,
            media_id: incoming.media.id,
            mime_type: incoming.media.mimeType ?? null,
            filename: incoming.media.filename ?? null,
            updated_at: new Date().toISOString(),
          });
          if (rememberError) console.error("[whatsapp] could not remember a document:", describeError(rememberError));
        }
        const docAsk = docSource && !humanOwnsThis && !assistantOwnsInput(session.feature) && featureOn("services.convert")
          ? parseDocConvertRequest({ text: incoming.text ?? "", source: docSource })
          : null;

        if (docAsk) {
          const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
            conversation_id: conversationId,
            wa_message_id: incoming.messageId,
            target: docAsk.target,
            options: { from: docAsk.from },
            source_media_id: incoming.media.id,
            source_mime: incoming.media.mimeType ?? null,
            // So the converted file keeps the name the sender knows it by.
            source_filename: incoming.media.filename ?? null,
            language: answerLanguage,
            spoken_input: spokenInput,
          });
          if (queueError && queueError.code !== "23505") {
            console.error("[whatsapp] could not queue a document conversion:", describeError(queueError));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            continue;
          }
          await replyWith(false, queuedNotice(answerLanguage), "reply");
          log("media_job", { outcome: "queued", target: docAsk.target, kind: "document" });
          EdgeRuntime.waitUntil(drainOneMediaJob());
          continue;
        }

        if (convertAsk && convertKind) {
          // The row first, then the answer, then the work. In that order
          // because the row is what makes the work survive this delivery: if
          // the runtime is torn down between the reply and the transcode, the
          // lease expires and the next delivery to arrive picks the job up.
          const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
            conversation_id: conversationId,
            wa_message_id: incoming.messageId,
            target: convertAsk.target,
            source_media_id: incoming.media.id,
            source_mime: incoming.media.mimeType ?? null,
            language: answerLanguage,
            spoken_input: spokenInput,
          });

          if (queueError && queueError.code !== "23505") {
            console.error("[whatsapp] could not queue a conversion:", describeError(queueError));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            continue;
          }

          // This is the message that answers Meta promptly, which is the whole
          // reason the queue exists: a transcode inside the delivery would run
          // past Meta's patience and earn a redelivery, and the redelivery
          // would start the same transcode again.
          await replyWith(false, queuedNotice(answerLanguage), "reply");
          log("media_job", { outcome: "queued", target: convertAsk.target, kind: convertKind });

          // And the work happens after the 200 has gone back. `voice-studio`
          // uses the same mechanism for the same reason.
          EdgeRuntime.waitUntil(drainOneMediaJob());
          continue;
        }

        // Every branch below calls a paid provider — transcription, vision or
        // document reading. Checked once here rather than four times below,
        // and before the download rather than after: a file that is about to
        // be refused should not be fetched first.
        if (!humanOwnsThis && !(await maySpend())) continue;

        if (incoming.media.kind === "audio") {
          /**
           * The whole chain, in one call, with its steps handed to it.
           *
           * Download and transcription are the same two functions this webhook
           * has always used — host-checked fetch, size ceiling enforced twice,
           * Groq then OpenAI. What `voiceToText` adds is a timeout and three
           * named outcomes, and what that buys is a suite that can drive a
           * corrupt file, a silent recording and a provider that never answers
           * without any of them touching the network.
           */
          const inAssistant = assistantOwnsInput(session.feature);
          if (inAssistant) {
            // Processing covers the *whole* chain, not just the model call:
            // downloading and transcribing are the slow half, and a sender
            // whose state says "waiting for your voice note" while the note is
            // already being transcribed is being told something untrue.
            session = { ...session, step: AI_PROCESSING };
            await saveSession();
          }

          /** Back where they were, whatever went wrong. Never left processing. */
          const recoverVoiceState = async () => {
            if (!inAssistant) return;
            session = { ...session, step: AI_VOICE_INPUT };
            await saveSession();
          };

          stage = "transcribe";
          const turn = await voiceToText(incoming.media.id, {
            download: (mediaId) => downloadMedia({ mediaId, kind: "audio", token, trace: correlationId }),
            transcribe: (input) => transcribeVoice({
              ...input,
              trace: correlationId,
              // Provider registry, after the fact and off the reply path (Phase 2I).
              record: (attempts, final) => EdgeRuntime.waitUntil(recordSttAttempts(db, attempts, final)),
            }),
          });

          if (turn.status === "media_failed") {
            log("voice_media_failed", { reason: turn.reason, ms: turn.ms });
            await reply(mediaFailureNotice(answerLanguage, "audio", turn.reason), "unsupported");
            await recoverVoiceState();
            continue;
          }
          if (turn.status === "not_heard") {
            log("voice_not_heard", { reason: turn.reason, ms: turn.ms });
            await reply(
              transcriptionFailureNotice(answerLanguage, noticeReasonFor(turn.reason)),
              "unsupported",
            );
            // Still waiting for a voice note: somebody whose recording did not
            // come through should be able to simply record it again.
            await recoverVoiceState();
            continue;
          }

          log("voice_heard", { provider: turn.provider, ms: turn.ms, chars: turn.text.length });
          // A transcription happened and a provider was paid for it.
          await spent("voice_in");
          questionText = [incoming.media.caption, turn.text].filter(Boolean).join("\n");

          // Store what was heard, so the transcript and the replayed history
          // read as a conversation rather than as a gap — and mark the row as
          // having arrived by voice, which the body prefix could only imply.
          await db
            .from("whatsapp_messages")
            .update({ body: `[voice] ${turn.text}`, medium: "voice" })
            .eq("wa_message_id", incoming.messageId);

          /**
           * The language a voice note is answered in.
           *
           * A transcript that plainly says what language it is wins, the same
           * way a typed question does: somebody who speaks Arabic is answered
           * in Arabic, whatever they once set. Whisper does mishear a language,
           * which is why `replyLanguage` will not switch on a stray word — it
           * wants a script carrying half the transcript before it decides.
           *
           * Everything that leaves undecided falls back the way it always did:
           * whatever this conversation has been speaking, then the preference,
           * and only then the raw transcript. A transcript too short or too
           * mixed to judge is exactly the one Whisper is worst at, and exactly
           * the one worth answering in the language already in use.
           */
          if (questionText.trim()) {
            const heardLanguage = detectLanguageCode(questionText);
            const spokenBefore = existing?.language as string | null | undefined;
            const settled = isSupportedLanguage(spokenBefore) ? spokenBefore : heardLanguage;
            answerLanguage = replyLanguage(settled, existing?.preferred_language as string | null, questionText);
            language = answerLanguage === "ar" ? "ar" : "en";
            parserLanguage = language;
          }

          // A preference asked for out loud is set here, where the words
          // finally exist. Before this, only a typed request counted.
          if (await applyPreferences(questionText)) {
            await recoverVoiceState();
            continue;
          }
        } else if (incoming.media.kind === "image" || incoming.media.kind === "sticker" ||
          // A picture sent "as a file" (HEIC, BMP, TIFF, AVIF, a full-size
          // JPEG) arrives as a document with an image type. It is a picture.
          (incoming.media.kind === "document" && isImageMime(incoming.media.mimeType))) {

          const downloaded = await downloadMedia({
            mediaId: incoming.media.id,
            kind: incoming.media.kind === "document" ? "image" : incoming.media.kind,
            token,
            trace: correlationId,
            extraMimes: CONVERTIBLE_IMAGE_MIMES,
          });
          if (!downloaded.ok) {
            await reply(mediaFailureNotice(answerLanguage, incoming.media.kind, downloaded.reason), "unsupported");
            continue;
          }

          // Any other picture format is made into a PNG the readers take.
          const normalised = await normaliseImage({
            bytes: downloaded.bytes,
            mimeType: downloaded.mimeType,
          });
          if (!normalised.ok) {
            log("image_convert_failed", { reason: `convert_${normalised.reason}`, chars: downloaded.bytes.byteLength });
            await reply(mediaFailureNotice(answerLanguage, incoming.media.kind, "unsupported_type"), "unsupported");
            continue;
          }
          const media = { ok: true as const, bytes: normalised.bytes, mimeType: normalised.mimeType };

          // ── Before a photograph leaves this server ────────────────────────
          //
          // Three things, in one call, in the order they have to happen.
          //
          // The MIME Meta reports comes from the sending client, so it is a
          // claim. `inspectImage` reads the bytes and refuses a file whose
          // real format is a different known format — a PDF sent as a JPEG is
          // not something a phone does by accident.
          //
          // The size ceiling in `MEDIA_LIMITS` bounds the download, not the
          // decode. A hundred-megapixel image compresses to a few megabytes of
          // flat colour and expands to hundreds of megabytes of pixels; the
          // dimensions are in the header, ahead of the pixels, so they are read
          // before anything is committed to.
          //
          // And then the metadata goes. A phone photograph carries EXIF, EXIF
          // carries GPS, and until now this function forwarded all of it to the
          // vision provider — for an audience that includes blind users
          // photographing their own medication and their own front door. The
          // picture is unchanged; only the part of it that was never the
          // picture is gone.
          const inspected = inspectImage(media.bytes, media.mimeType);
          if (!inspected.ok) {
            log("image_rejected", { reason: inspected.reason, chars: media.bytes.byteLength });
            await reply(unreadableNotice(answerLanguage, "image"), "unsupported");
            continue;
          }
          log("image_accepted", {
            // The slash is replaced because a telemetry label has to look like
            // a label: `sanitiseFields` drops `image/jpeg` and would have made
            // this field silently vanish from every log line.
            kind: inspected.sniffed.replace("/", "_"),
            // A count of bytes removed, never what they said.
            chars: inspected.removed,
            ok: inspected.stripped,
          });

          // ── Which of the five modes is this picture for? ──────────────
          //
          // The caption wins when there is one, because it is the most recent
          // thing the sender said. Otherwise a mode armed by an earlier message
          // — typically a voice note, which is the accessible way to set one —
          // applies, provided it has not gone stale. Neither present means the
          // general "what is this attachment" prompt, which is the behaviour
          // that existed before modes.
          const captionRequest = parseVisionMode(incoming.media.caption);
          const armedAt = existing?.pending_vision_at
            ? Date.parse(existing.pending_vision_at as string)
            : 0;
          const armedIsFresh = armedAt > 0 && Date.now() - armedAt < VISION_MODE_TTL_MS;
          const armedMode = armedIsFresh
            ? (existing?.pending_vision_mode as VisionMode | null) ?? null
            : null;

          const mode = captionRequest?.mode ?? armedMode;
          const modeTarget = captionRequest
            ? captionRequest.target
            : (existing?.pending_vision_target as string | null) ?? null;

          // Consumed whether or not it was used: a mode that survived its
          // picture would reinterpret the next, unrelated one.
          if (existing?.pending_vision_mode) {
            await db
              .from("whatsapp_conversations")
              .update({ pending_vision_mode: null, pending_vision_target: null, pending_vision_at: null })
              .eq("id", conversationId);
          }

          // ── Read it here first, when "here" can actually do the job ───
          //
          // Only for `read_text`. Tesseract reads words; it does not describe a
          // room, find an object in one, or read an expiry date off a curved
          // packet, and those are what the other four modes ask for. Sending
          // them here would trade a good answer for a cheap one.
          //
          // Every failure below falls through to exactly the code that ran
          // before this block existed, so the worst outcome is the current
          // outcome plus the local deadline. A blind user who asks a sign to be
          // read is the most common thing this assistant is asked to do, and it
          // is now the one thing that does not depend on a funded provider
          // account — but only when the local read is unambiguously good.
          if (mode === "read_text") {
            const local = await readTextLocally({
              // The stripped copy, the same bytes the model would have seen.
              bytes: inspected.bytes,
              mimeType: media.mimeType,
              answerLanguage,
            });
            log("local_ocr", {
              ok: local.ok,
              reason: local.ok ? "read" : local.reason,
              // A length and a duration. Never the words.
              chars: local.ok ? local.text.length : 0,
              ms: local.ok ? local.ms : 0,
            });
            if (local.ok) {
              await reply(clampReply(local.text), "reply");
              continue;
            }
          }

          // ── The barcode, which has no language ────────────────────────
          //
          // Only for `product`, the mode that already asks for "the product or
          // its barcode". zbar cannot describe a room or find a cane, so the
          // other modes would spend a scan to learn nothing.
          //
          // This does not replace the model, it precedes it. Nobody asked to
          // hear thirteen digits read aloud — they asked what they are holding,
          // and the model answers that. What the scan changes is that the model
          // is *told* the number instead of squinting at it, and a misread
          // digit on a box of medicine is not a cosmetic error.
          //
          // It is also the first local capability that serves this channel's
          // whole audience. Local OCR is English-only because Arabic
          // recognition does not work on this box; a barcode is digits, and
          // digits are the same in every language.
          let barcodeTruth: string | null = null;
          let barcodeText: string | null = null;
          if (mode === "product") {
            const scan = await scanBarcodes({
              bytes: inspected.bytes,
              mimeType: media.mimeType,
            });
            log("barcode", {
              ok: scan.ok,
              reason: scan.ok ? "decoded" : scan.reason,
              // Counts and a duration. Never the payload: a QR code routinely
              // carries somebody's booking reference.
              found: scan.ok ? scan.symbols.length : 0,
              ms: scan.ok ? scan.ms : 0,
            });
            if (scan.ok) {
              barcodeTruth = barcodeGroundTruth(productCodes(scan.symbols));
              // Never merged into the prompt. A sticker is attacker-controlled
              // text and this is the one path that keeps it out of one.
              barcodeText = qrCodeNotice(answerLanguage, textPayloads(scan.symbols));
            }
          }

          const basePrompt = mode
            ? visionSystemPrompt(mode, LANGUAGE_ENDONYM[answerLanguage], modeTarget)
            : undefined;

          // A photographed page is how most people send a report: they do
          // not have the PDF, they have the paper. Same instruction as the
          // document path — including the sentence that tells the model to
          // refuse when what it is looking at is the scan itself rather than a
          // written report, which is the one judgement only the model can make.
          const explainReportImage = !humanOwnsThis && !assistantOwnsInput(session.feature) &&
            featureOn("health.report") && asksToExplainReport(incoming.media.caption ?? "");

          // A plain "describe this" for a picture that was described before is
          // answered from the cache: no provider, no wait. Anything the sender
          // asked or armed is a different question and never comes from here.
          const cacheDb = { rpc: (fn: string, args: Record<string, unknown>) => db.rpc(fn, args) };
          const cacheKey = isCacheableDescription({
            caption: incoming.media.caption,
            mode,
            explainReport: explainReportImage,
            hasBarcodeContext: !!barcodeTruth,
          })
            ? await imageHash(inspected.bytes)
            : null;
          const cachedAnswer = cacheKey ? await readCachedDescription(cacheDb, cacheKey, answerLanguage) : null;
          if (cachedAnswer) log("image_cache", { outcome: "hit" });

          const seen = cachedAnswer ? { readable: true, answer: cachedAnswer } : await understandImage({
            // The stripped copy. This is the line that makes the whole check
            // load-bearing rather than decorative.
            bytes: inspected.bytes,
            mimeType: media.mimeType,
            question: explainReportImage
              ? reportPrompt(LANGUAGE_ENDONYM[answerLanguage])
              : incoming.media.caption ?? "",
            languageName: LANGUAGE_ENDONYM[answerLanguage],
            systemPrompt: barcodeTruth ? `${basePrompt ?? ""} ${barcodeTruth}`.trim() : basePrompt,
            // The stronger model only where the description is the answer.
            targets: (!mode || mode === "describe") && !explainReportImage ? describeTargetsFor(incoming.media.caption) : undefined,
          });

          if (cacheKey && !cachedAnswer && seen?.readable && seen.answer) {
            await storeDescription(cacheDb, cacheKey, answerLanguage, seen.answer);
          }

          // ── The small model on the server, only when every paid one failed ──
          //
          // `!seen` means no provider produced an answer at all: out of credit,
          // rate-limited, down. A model that answered "I could not read it" is
          // an answer and is not second-guessed here. Off unless
          // LOCAL_DESCRIBE=on and the server's model is running; either missing
          // leaves `answered` null and the sender gets exactly what they got before.
          let answered = seen;
          // Also when the provider that answered said it could not read the
          // picture. With the funded chain out of credit, the answer comes from
          // the weakest fallback (a Gemini flash-lite), which says "unclear" for
          // photographs the server's own model describes well — and an answer
          // that is not a description is not worth more than none.
          if ((!seen || !seen.readable || !seen.answer) && (!mode || mode === "describe") && !explainReportImage) {
            const local = await describeLocally({
              bytes: inspected.bytes,
              mimeType: media.mimeType,
              answerLanguage,
            });
            // Outcome and duration only. Never the description.
            log("local_describe", {
              ok: local.ok,
              reason: local.ok ? "described" : local.reason,
              chars: local.ok ? local.text.length : 0,
              ms: local.ok ? local.ms : 0,
            });
            if (local.ok) answered = { readable: true, answer: local.text };
          }
          // "I could not read it" is a real answer and is passed on as one,
          // rather than being dressed up as a description.
          if (!answered || !answered.readable || !answered.answer) {
            // Unless the scanner read something the model could not. A
            // photograph of a QR code on a poster is exactly that case: the
            // model sees a square it cannot decode and gives up, while the link
            // inside it is the only thing the sender wanted.
            if (barcodeText) {
              await reply(clampReply(barcodeText), "reply");
              continue;
            }
            await reply(unreadableNotice(answerLanguage, "image"), "unsupported");
            continue;
          }
          await spent("image");
          const imageAnswer = clampReply(
            barcodeText ? `${answered.answer}\n\n${barcodeText}` : answered.answer,
          );
          // Appended by code on this path too. A photographed page and a PDF
          // are the same report; they must not carry different caveats.
          if (explainReportImage) log("report", { kind: "image", outcome: "explained" });
          await reply(
            explainReportImage
              ? `${imageAnswer}\n\n${say("reportDisclaimer", answerLanguage)}`
              : imageAnswer,
            "reply",
          );
          continue;
        } else if (incoming.media.kind === "document") {
          // ── "Translate this" ──────────────────────────────────────────────
          //
          // Checked before the download, because the worker downloads it again
          // and fetching a twelve-megabyte report twice to answer one request
          // is bandwidth spent for nothing.
          //
          // Queued rather than answered here for a sharper reason than a
          // transcode: a conversion is one call to ffmpeg, and a translation is
          // one provider call per chunk. A PDF is many chunks, so this is
          // slower than the thing the queue was built for, not faster.
          // Gated on the row that advertises this, which is now "Read a
          // document" under Files — not on "Translate" under Photos, which is
          // the photo feature and was only ever the nearest id when documents
          // had no row of their own. `isFlaggedOff` walks the parents, so
          // switching off Files switches this off with it.
          const translateAsk = !humanOwnsThis && !assistantOwnsInput(session.feature) &&
              featureOn("ocr.document")
            ? parseVisionMode(incoming.media.caption ?? "")
            : null;

          if (translateAsk?.mode === "translate") {
            const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
              conversation_id: conversationId,
              wa_message_id: incoming.messageId,
              operation: "translate",
              // The endonym, because that is what the prompt is written with.
              // Absent, the sender's own language is the obvious target: they
              // asked in it.
              target: translateAsk.target ?? LANGUAGE_ENDONYM[answerLanguage],
              source_media_id: incoming.media.id,
              source_mime: incoming.media.mimeType ?? null,
              // Only for telling a subtitle file from a text file: WhatsApp
              // hands over an `.srt` as `application/octet-stream`, and
              // translating one as prose destroys its timings.
              source_filename: incoming.media.filename ?? null,
              language: answerLanguage,
              spoken_input: spokenInput,
            });

            if (queueError && queueError.code !== "23505") {
              console.error("[whatsapp] could not queue a translation:", describeError(queueError));
              await reply(featureErrorNotice(answerLanguage), "unsupported");
              continue;
            }

            await replyWith(false, queuedNotice(answerLanguage), "reply");
            log("media_job", { outcome: "queued", target: "translate", kind: "document" });
            EdgeRuntime.waitUntil(drainOneMediaJob());
            continue;
          }

          const media = await downloadMedia({
            mediaId: incoming.media.id,
            kind: "document",
            token,
            trace: correlationId,
          });
          if (!media.ok) {
            await reply(mediaFailureNotice(answerLanguage, "document", media.reason), "unsupported");
            continue;
          }

          // ── A medical report ────────────────────────────────────────
          //
          // The same reader, given a different instruction. A lab result or a
          // radiologist's report is a page of terminology written for another
          // clinician, and somebody holding one — especially somebody having it
          // read aloud to them — is entitled to know what the words mean.
          //
          // What they are not given is what the findings mean *for them*. That
          // is a diagnosis, it belongs to a doctor who has examined them, and
          // the instruction says so at length because this is the direction in
          // which being wrong costs the most.
          const explainReport = !humanOwnsThis && !assistantOwnsInput(session.feature) &&
            featureOn("health.report") && asksToExplainReport(incoming.media.caption ?? "");

          const read = await understandDocument({
            bytes: media.bytes,
            mimeType: media.mimeType,
            filename: incoming.media.filename,
            question: explainReport
              ? reportPrompt(LANGUAGE_ENDONYM[answerLanguage])
              : incoming.media.caption ?? "",
            languageName: LANGUAGE_ENDONYM[answerLanguage],
            local: async (text, task) => {
              // A health report has its own careful prompt; the small model does not get it.
              if (explainReport) return null;
              const result = await summarizeLocally({ text, language: answerLanguage, task });
              // A text the server's model could only read part of is the chain's to answer.
              const usable = result.ok && !result.truncated;
              log("local_summarize", usable ? { ok: true, ms: result.ms } : { ok: false, reason: result.ok ? "truncated" : result.reason });
              return usable ? result.text : null;
            },
          });
          if (!read.ok) {
            // Each reason needs a different thing from the sender, so each one
            // says a different thing back. A scan needs a photograph of the
            // page — which this assistant reads well — an empty file needs a
            // different file, a protected one needs an unprotected copy, and a
            // provider fault needs nothing from them at all.
            await reply(
              read.reason === "unreadable_format"
                ? unsupportedDocumentNotice(answerLanguage)
                : read.reason === "scanned_pdf"
                  ? scannedPdfNotice(answerLanguage)
                  : read.reason === "encrypted_pdf"
                    ? encryptedDocumentNotice(answerLanguage)
                    : read.reason === "empty"
                      ? emptyDocumentNotice(answerLanguage)
                      // A Word file or a deck that opened and had no words in
                      // it needs different advice from one that would not open
                      // at all: photograph the page, versus send it as a PDF.
                      : read.reason === "office_no_text"
                        ? emptyOfficeNotice(answerLanguage, officeKind(media.mimeType) ?? "docx")
                        : read.reason === "office_corrupt"
                          ? corruptOfficeNotice(answerLanguage)
                          : read.reason === "no_reader"
                            ? noReaderNotice(answerLanguage, "document")
                            : unreadableNotice(answerLanguage, "document"),
              "unsupported",
            );
            continue;
          }
          if (!read.value.readable || !read.value.answer) {
            await reply(unreadableNotice(answerLanguage, "document"), "unsupported");
            continue;
          }
          await spent("document");
          // The caveat is appended here, by code, exactly as the medicine
          // disclaimer is: an explanation that was *asked* to carry one is an
          // explanation that can decide not to.
          if (explainReport) log("report", { kind: "document", outcome: "explained" });
          await reply(
            explainReport
              ? `${clampReply(read.value.answer)}\n\n${say("reportDisclaimer", answerLanguage)}`
              : clampReply(read.value.answer),
            "reply",
          );
          continue;
        } else if (incoming.media.kind === "video") {
          // Checked before the download: with no provider funded to watch it,
          // fetching several megabytes of clip only to refuse is bandwidth
          // spent to arrive at the same sentence.
          if (!VIDEO_READING_AVAILABLE) {
            await reply(noReaderNotice(answerLanguage, "video"), "unsupported");
            continue;
          }

          const media = await downloadMedia({ mediaId: incoming.media.id, kind: "video", token, trace: correlationId });
          if (!media.ok) {
            await reply(mediaFailureNotice(answerLanguage, "video", media.reason), "unsupported");
            continue;
          }
          // Capped far below the media limit: a model reads a video by sampling
          // frames and the cost climbs with length. A support question is
          // answered by a few seconds of screen recording.
          if (media.bytes.byteLength > MAX_VIDEO_BYTES) {
            await reply(videoTooLongNotice(answerLanguage), "unsupported");
            continue;
          }

          const watched = await understandVideo({
            bytes: media.bytes,
            mimeType: media.mimeType,
            question: incoming.media.caption ?? "",
            languageName: LANGUAGE_ENDONYM[answerLanguage],
          });
          if (!watched || !watched.readable || !watched.answer) {
            await reply(unreadableNotice(answerLanguage, "video"), "unsupported");
            continue;
          }
          await spent("video");
          await reply(clampReply(watched.answer), "reply");
          continue;
        } else {
          await reply(unsupportedTypeNotice(answerLanguage, incoming.media.kind), "unsupported");
          continue;
        }
      } else if (incoming.unsupportedType) {
        await reply(unsupportedTypeNotice(answerLanguage, incoming.unsupportedType), "unsupported");
        continue;
      }

      if (!questionText.trim()) {
        await reply(unsupportedTypeNotice(answerLanguage, incoming.media?.kind ?? "empty"), "unsupported");
        continue;
      }

      // ── The navigation engine ─────────────────────────────────────────
      //
      // Everything about *where the sender is* is decided in
      // `whatsappEngine.ts`, which is pure: it reads the message, the session
      // and the clock, and returns one of three answers. This block performs
      // them and nothing else.
      //
      //   reply       - the engine answered. Send it, save, done.
      //   delegate    - a feature owns this message. Run its handler, inside a
      //                 try/catch that never shows the sender an internal error.
      //   passthrough - not navigation. Fall through to the conversational
      //                 pipeline below, exactly as before this engine existed.
      //
      // The third case is why adding this layer changed nothing that already
      // worked: a customer who has never seen a menu and simply asks a question
      // matches no command and no number, and reaches the same code as always.
      stage = "route";
      const outcome = runEngine(
        {
          text: questionText,
          kind: engineMessageKind(incoming),
          selection: incoming.selection,
        },
        session,
        {
          language: answerLanguage,
          nowMs: Date.now(),
          timeoutMs: sessionTimeoutMs(),
          available: availableCapabilities(),
          disabled,
          isNewConversation: isNew,
          // The fail-closed flag. Passed to the engine, which passes it to the
          // router, so a tap, a number and a word all meet the same answer.
          configVerified,
        },
      );
      session = outcome.session;

      log("route", {
        outcome: outcome.kind,
        reason: outcome.reason,
        node: currentNodeId(session),
        feature: session.feature,
      });

      if (outcome.kind === "reply") {
        // Standing in the assistant.s own menu is a state, so the transcript and
        // the next delivery both know where the sender is.
        if (currentNodeId(session) === "assistant") session = { ...session, step: AI_MENU };
        // Cancelling has to cancel the thing that is actually pending. The
        // camera modes were armed before this engine existed and keep their own
        // column with its own ten-minute clock, so "#" clears that too —
        // otherwise a cancelled request would still be waiting for a photo, and
        // the next unrelated picture would be answered as if it were this one.
        if (outcome.reason === "cancel_command") {
          await db
            .from("whatsapp_conversations")
            .update({ pending_vision_mode: null, pending_vision_target: null, pending_vision_at: null })
            .eq("id", conversationId);
        }
        for (const [index, message] of outcome.replies.entries()) {
          // Buttons only on a text that ends the turn; one followed by a menu has its own choices.
          const ends = index === outcome.replies.length - 1;
          if (message.type === "text") await replyWith(!ends ? false : outcome.reason === "help_command" ? "navigate" : undefined, message.text, "reply");
          else await sendMenu(message.nodeId, answerLanguage, { note: message.note });
        }
        await saveSession();
        continue;
      }

      if (outcome.kind === "delegate") {
        const node = outcome.node;
        try {
          // A feature the sender has just opened introduces itself; one they
          // are already inside gets the message. The distinction is the
          // engine's, not each feature's, so no feature has to remember it.
          const opening = outcome.reason === "selection";

          if (node.handler === "ai_ask" || node.handler === "ai_voice") {
            const step = node.handler === "ai_ask" ? AI_TEXT_INPUT : AI_VOICE_INPUT;
            if (opening) {
              // Opening the state and saying so. The step is what makes the
              // *next* message a question rather than a menu command, and it is
              // cleared by the engine's own rules — 0, 00, # and the timeout —
              // so this feature implements none of them again.
              session = {
                ...session,
                step,
                pending: { operation: step, startedAt: new Date().toISOString() },
              };
              await reply(
                assistantSays(node.handler === "ai_ask" ? "askForQuestion" : "askForVoice", answerLanguage),
                "reply",
              );
              await saveSession();
              continue;
            }
            // Already inside: this message is the question. A typed message in
            // the voice state is still answered — insisting on a voice note
            // from somebody who has just typed their question is pedantry.
            await saveSession();
            // falls through to the assistant pipeline
          } else if (node.handler === "ai_new") {
            // A line drawn, not a delete. Everything before stays exactly where
            // it is — the team triaging an escalation still needs it — and the
            // replay simply starts here. The summary goes with it: a summary
            // describes the thread it was written for.
            await db
              .from("whatsapp_conversations")
              .update({
                ai_thread_id: crypto.randomUUID(),
                ai_thread_started_at: new Date().toISOString(),
                summary: null,
                summary_updated_at: null,
                summarized_message_count: 0,
              })
              .eq("id", conversationId);
            log("ai_thread_reset", { state: AI_NEW_CONVERSATION });

            // Left ready for the next question rather than at a menu: somebody
            // who just asked for a new conversation wants to start one.
            session = {
              ...session,
              feature: "assistant.ask",
              path: ["main", "assistant", "assistant.ask"],
              step: AI_TEXT_INPUT,
              pending: { operation: AI_TEXT_INPUT, startedAt: new Date().toISOString() },
              context: {},
            };
            await reply(assistantSays("newThread", answerLanguage), "reply");
            await saveSession();
            continue;
          } else if (node.handler === "help") {
            await replyWith("navigate", say("help", answerLanguage), "reply");
            await saveSession();
            continue;
          } else if (node.handler === "language_menu") {
            // The same list, the same ids, the same builder as the one a new
            // sender meets. Changing your language later is the same act as
            // choosing it the first time, and a second list to maintain would
            // be a second list to let drift.
            await sendLanguageMenu(delivery, 1);
            await saveSession();
            continue;
          } else if (node.handler === "voice_settings") {
            // The explainer first, unchanged: how replies are delivered is the
            // question most people came here to ask, and it is answered without
            // an account, a clone or a network round trip.
            await reply(voiceModeExplainer(answerLanguage), "reply");

            // Then, for a linked sender, which of their own voices answers them.
            // A number with no account is told how to get one rather than shown
            // an empty list — and no lookup happens for it at all.
            const identity = await db.rpc("whatsapp_identity_state", { _wa_phone: incoming.from });
            const linked = (identity.data as { linked?: boolean } | null)?.linked === true;
            if (!linked) {
              await reply(voiceNeedsAccountNotice(answerLanguage), "reply");
            } else {
              const { data: rows, error: voiceError } = await db
                .rpc("whatsapp_voice_options", { _wa_phone: incoming.from });
              if (voiceError) {
                console.error("[whatsapp] voice options lookup failed:", describeError(voiceError));
                log("voice_choice", { outcome: "unavailable" });
              } else {
                const options = readVoiceOptions(rows);
                if (options.length === 0) {
                  await reply(noVoicesNotice(answerLanguage), "reply");
                } else {
                  await sendVoiceChoice(delivery, voiceChoiceRows(options, answerLanguage), answerLanguage);
                  log("voice_choice", { outcome: "offered", count: options.length });
                }
              }
            }
            await saveSession();
            continue;
          } else if (node.handler === "prompt") {
            // Built, and waiting for the thing it acts on. The row exists so the
            // capability can be found by somebody who does not know it is
            // there; the intro says what to send, and the arrival path further
            // down answers it. No step is armed on purpose — a document is read
            // wherever the sender is, so requiring them to be "inside" this row
            // would invent a state the feature does not have and could then
            // lose them in.
            await reply(
              localized(node.intro ?? node.description, answerLanguage),
              "reply",
            );
            session = releaseFloor(session);
            await saveSession();
            continue;
          } else if (node.handler === "info") {
            // Built elsewhere. The row exists so that the part of Visionex it
            // names can be found from here, and the intro is the answer: what
            // the thing is, where the rest of it lives on the site, and how to
            // reach a person about it. Nothing is armed and nothing is waited
            // for — a sentence is the whole feature.
            //
            // Four of these rows now carry a live part after the sentence
            // (rates, simulations, voice rooms, the leaderboard). It is public
            // data, and when it cannot be read the sentence still goes out.
            const live = await liveAppendix(node.id, answerLanguage, liveSources());
            await reply(
              live
                ? `${localized(node.intro ?? node.description, answerLanguage)}\n\n${live}`
                : localized(node.intro ?? node.description, answerLanguage),
              "reply",
            );
            if (live) log("live_section", { reason: node.id, outcome: "shown" });
            session = releaseFloor(session);
            await saveSession();
            continue;
          } else if (node.handler === "services") {
            // The Service Center, which is a directory rather than a feature:
            // everything it names is built, on the site, and has been for
            // longer than this channel has existed. What this does is find the
            // right one and hand over its page.
            //
            // Opening it shows the areas. Typing while inside it is a search —
            // "بدي محامي", "nutrition" — matched against the catalogue's own
            // retrieval strings, so the words that find a service here are the
            // words that find it in the site's own search.
            if (opening) {
              await sendServiceHubs(delivery, answerLanguage);
              log("services", { outcome: "hubs" });
              await saveSession();
              continue;
            }

            // `questionText`, not `incoming.text`: a voice note has already
            // been transcribed into it by here, so somebody who says what they
            // need searches on the same words somebody who types it does.
            const matches = searchServices(questionText);
            if (matches.length > 0) {
              log("services", { outcome: "matched", count: matches.length });
              await sendServiceMatches(delivery, matches, answerLanguage);
              await saveSession();
              continue;
            }

            // Nothing in the catalogue answers this, so it was probably never a
            // question about the catalogue. Standing in a directory is not a
            // promise that every later sentence is a search, and "I found no
            // Visionex service for that" is a poor answer to "what is the
            // weather in Amman". The floor is released and the message carries
            // on to the pipeline that can answer it — the sender is still in
            // the directory as far as Back is concerned, and their next words
            // reach the assistant.
            log("services", { outcome: "no_match" });
            session = releaseFloor(session);
            await saveSession();
            // falls through, still carrying what they asked
          } else if (node.handler === "games") {
            // The Arcade. Opening it shows the kinds of game there are; typing
            // while inside it names one — "chess", «شطرنج», "puzzle" — matched
            // against the catalogue's own retrieval strings, so the words that
            // find a game here are the words that find it on the site.
            if (opening) {
              await sendGameCategories(delivery, 0, answerLanguage);
              log("games", { outcome: "categories" });
              await saveSession();
              continue;
            }

            // `questionText`, not `incoming.text`: a voice note has already been
            // transcribed into it by here, so saying the name of a game works
            // the same as typing it.
            const found = searchGames(questionText);
            if (found.length > 0) {
              log("games", { outcome: "matched", count: found.length });
              await sendGameMatches(delivery, found, answerLanguage);
              await saveSession();
              continue;
            }

            // Nothing in the Arcade answers this, so it was probably never
            // about the Arcade. Standing in a games menu is not a promise that
            // every later sentence names a game — the floor is released and the
            // message carries on to the pipeline that can answer it.
            log("games", { outcome: "no_match" });
            session = releaseFloor(session);
            await saveSession();
            // falls through, still carrying what they asked
          } else if (node.handler === "audiobook") {
            await playAudiobookStep(startAudiobook(answerLanguage, await naturalVoiceReady()));
            continue;
          } else if (node.handler === "montage") {
            // Files of drafts nobody can reach any more.
            await db.from("whatsapp_montage_items").delete()
              .lt("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString());
            await playMontageStep(startMontage(answerLanguage, crypto.randomUUID()));
            continue;
          } else if (node.handler === "coming_soon") {
            await reply(
              node.intro
                ? localized(node.intro, answerLanguage)
                : comingSoonNotice(answerLanguage, localized(node.title, answerLanguage)),
              "reply",
            );
            session = releaseFloor(session);
            await saveSession();
            continue;
          } else if (node.phrase) {
            // A leaf that stands in for words: hand those words to the code
            // that already answers them. This is the whole reason the engine
            // needed to reimplement nothing.
            if (opening) questionText = localized(node.phrase, parserLanguage);
            await saveSession();
            // falls through, now carrying the phrase
          } else {
            await reply(comingSoonNotice(answerLanguage, localized(node.title, answerLanguage)), "reply");
            session = releaseFloor(session);
            await saveSession();
            continue;
          }
        } catch (e) {
          // The sender never sees this. They see a sentence, and they stay
          // exactly where they were: a failed feature must not also lose
          // somebody their place.
          console.error(`[whatsapp] feature ${node.id} failed:`, describeError(e));
          log("feature_error", { node: node.id });
          await reply(featureErrorNotice(answerLanguage), "unsupported");
          await saveSession();
          continue;
        }
      } else {
        await saveSession();
      }

      /**
       * Whether the AI Assistant owns whatever was just sent.
       *
       * Somebody who chose "Ask AI" and then typed «الطقس» asked the assistant
       * about the weather. Answering with a forecast card would be a different
       * feature interrupting a conversation it was never part of — so while the
       * assistant holds the floor, the capability parsers below stand down.
       * They are still reached by everyone else, which is every sender who has
       * not opened the assistant.
       */
      const aiFocused = assistantOwnsInput(session.feature);

      // `featureOn` used to be declared here, five hundred lines below the two
      // media branches that call it. See its declaration further up.


      if (!aiFocused && asksForMenu(questionText)) {
        await sendMenu(ROOT_ID, answerLanguage);
        await saveSession();
        continue;
      }

      // ── "Read it to me" ───────────────────────────────────────────────────
      //
      // A written answer, then a request to hear it. That request has no question
      // in it — it points at the last answer — so it used to fall through to the
      // model, which has no speech tool and said it could not make audio. Here it
      // is a feature: the earlier answer is found, spoken, and nothing else about
      // the delivery changes (same voice, same cache, same synthesis path).
      //
      // Runs for the assistant's own floor too: somebody who asked it for a story
      // is exactly who asks to hear it. Typed text and voice notes both reach
      // here; a picture or a file does not.
      if (!humanOwnsThis && (!incoming.media || spokenInput) && !incoming.selection) {
        // Audio asked for in words is read by Visionex's own voices, in the
        // studio, with the choice of voice and music. The cloud voice below is
        // what is left: a language no local voice reads, a studio that is off
        // or not configured, or a day's allowance already used.
        const studioOpen = async (): Promise<boolean> => {
          if (!featureOn("listen.audiobook") || !processorAvailable()) return false;
          if (isOwner(incoming.from, configuredOwner)) return true;
          const { count } = await db
            .from("whatsapp_media_jobs")
            .select("id", { count: "exact", head: true })
            .eq("conversation_id", conversationId)
            .eq("operation", "montage")
            .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString());
          return (count ?? 0) < MONTAGE_DAILY_LIMIT;
        };
        const readInStudio = async (written: string, request: string): Promise<boolean> => {
          const words = speakableText(written).trim();
          const readingIn = words ? readingLanguage(words, answerLanguage) : null;
          if (!readingIn || words.length > MAX_AUDIOBOOK_CHARS || !(await studioOpen())) return false;
          const natural = readingIn === "ar" && await naturalVoiceReady();
          await playAudiobookStep(startReadingOf(answerLanguage, { text: words }, readingIn, readingChoices(request), natural));
          return true;
        };
        const recentAnswers = async () => {
          const { data } = await db
            .from("whatsapp_messages")
            .select("direction, kind, body, created_at")
            .eq("conversation_id", conversationId)
            .eq("direction", "outbound")
            .eq("kind", "reply")
            .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString())
            .order("created_at", { ascending: false })
            .limit(8);
          return data ?? [];
        };

        const readRequest = parseReadAloud(questionText);

        // «ضيف عليها موسيقى», «بصوت الراوي»: the same words, made again. The
        // radio used to answer the first by looking for a station.
        const change = readRequest ? null : parseAudioChange(questionText);
        if (change && (await studioOpen())) {
          const { data: made } = await db
            .from("whatsapp_media_jobs")
            .select("source_media_id, options, created_at")
            .eq("conversation_id", conversationId)
            .eq("operation", "montage")
            .eq("options->>audiobook", "true")
            .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString())
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          const rows = await recentAnswers();
          const answer = pickAnswerToRead(rows, readAloudNotices());
          const answeredAt = rows.find((row) => row.body === answer)?.created_at ?? "";
          // The newer of the two is what "it" means: a story written since the
          // last reading is not the last reading.
          const earlier = made && (!answer || made.created_at > answeredAt)
            ? (made.options as { voice?: string; music?: string; text?: string; mime?: string; filename?: string })
            : null;
          const text = earlier ? earlier.text : speakableText(answer ?? "").trim();
          const source = earlier && !text && made
            ? { mediaId: made.source_media_id, mime: earlier.mime, filename: earlier.filename }
            : undefined;
          if (text || source) {
            const readingIn = text ? readingLanguage(text, answerLanguage) : answerLanguage;
            if (readingIn && (text?.length ?? 0) <= MAX_AUDIOBOOK_CHARS) {
              // What is not being changed stays as it was; what is, and was
              // not named, is asked.
              const keepVoice = change.voice ??
                (change.changes === "music" && isAudiobookVoice(earlier?.voice) ? earlier.voice : undefined);
              const keepMusic = change.music ??
                (change.changes === "voice" && isAudiobookMusic(earlier?.music) ? earlier.music : undefined);
              await playAudiobookStep(startReadingOf(
                answerLanguage,
                source ? { source } : { text },
                readingIn,
                { ...(keepVoice ? { voice: keepVoice } : {}), ...(keepMusic ? { music: keepMusic } : {}) },
                readingIn === "ar" && await naturalVoiceReady(),
              ));
              log("read_aloud", { outcome: "changed", source: earlier ? "reading" : "previous" });
              continue;
            }
          }
        }

        const looksLikeText = !readRequest && textAfterPrompt(questionText) !== null;

        // The message after «send me the text» is the text. One cheap read of the
        // latest outbound row, and only when the message could be that text.
        let awaitingText = false;
        if (looksLikeText) {
          const { data: lastOut } = await db
            .from("whatsapp_messages")
            .select("body, created_at")
            .eq("conversation_id", conversationId)
            .eq("direction", "outbound")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          awaitingText = isAwaitingTextToRead(lastOut, readAloudPrompts(), Date.now());
        }

        if (readRequest?.kind === "ask") {
          if (await studioOpen()) {
            await playAudiobookStep(startAudiobook(answerLanguage, await naturalVoiceReady()));
            log("read_aloud", { outcome: "studio_asked" });
            continue;
          }
          await reply(say("readAloudAsk", answerLanguage), "reply");
          await saveSession();
          log("read_aloud", { outcome: "asked_for_text" });
          continue;
        }

        if (readRequest || awaitingText) {
          let text: string | null = null;
          let source = "previous";
          if (readRequest?.kind === "inline") {
            text = readRequest.text;
            source = "inline";
          } else if (awaitingText) {
            text = textAfterPrompt(questionText);
            source = "sent";
          } else {
            text = pickAnswerToRead(await recentAnswers(), readAloudNotices());
          }

          if (!text) {
            await reply(say("readAloudNothing", answerLanguage), "reply");
            await saveSession();
            log("read_aloud", { outcome: "nothing_to_read" });
            continue;
          }

          // Only a request that points back can name a voice or music; a text to
          // be read is content, whatever words are in it.
          if (await readInStudio(text, source === "previous" ? questionText : "")) {
            log("read_aloud", { outcome: "studio", source, chars: text.length });
            continue;
          }

          // Spoken, in as many notes as a read-aloud may be, and a failure says so
          // in a sentence rather than the generic one: the text is already above.
          readAloud = true;
          spokenParts = READ_ALOUD_PARTS;
          failureNoticeText = say("readAloudFailed", answerLanguage);
          const cut = exceedsReadAloud(text);
          await reply(text, "reply");
          if (cut) await reply(say("readAloudCut", answerLanguage), "reply");
          await saveSession();
          log("read_aloud", { outcome: "spoken", source, chars: text.length, cut });
          continue;
        }
      }

      // ── Your account, and the orders on it ────────────────────────────
      //
      // The one feature here that has to know *who* is writing, and the only
      // one that refuses to guess. `bazaar_orders.shipping_phone` is free text
      // a buyer typed at checkout and is frequently a courier's or a relative's
      // number, so nothing below ever reads it: a number is bound to an account
      // by a code emailed to that account, or it is bound to nothing and the
      // lookup returns nothing at all.
      //
      // Placed after the engine on purpose. `0`, `#` and the session timeout
      // therefore cancel a half-finished link exactly as they cancel a
      // half-finished upload, and this feature re-implements none of that.
      const accountStep = isAccountStep(session.step) ? session.step : null;
      const accountIntent = aiFocused ? null : parseAccountIntent(questionText);

      if (!humanOwnsThis && (accountStep || accountIntent)) {
        /** Leaves the flow without leaving the sender anywhere strange. */
        const closeAccountFlow = () => {
          session = { ...session, feature: null, step: null, pending: null };
        };
        const enterAccountStep = (step: string) => {
          session = {
            ...session,
            feature: ACCOUNT_FEATURE,
            path: ["main", "services", ACCOUNT_FEATURE],
            step,
            pending: { operation: step, startedAt: new Date().toISOString() },
          };
        };

        // The words door, the same one every other feature has: a flag with a
        // way around it is not a flag.
        if (!featureOn(ACCOUNT_FEATURE)) {
          await reply(say("unavailable", answerLanguage), "unsupported");
          closeAccountFlow();
          await saveSession();
          continue;
        }

        // An address or a code dictated into a voice note is an address or a
        // code the transcriber guessed at, and one wrong character fails
        // silently. The same refusal onboarding already makes, for the same
        // reason, and only during these two steps.
        if (spokenInput && accountStep) {
          await reply(say("onboardingNeedsText", answerLanguage), "reply");
          await saveSession();
          continue;
        }

        try {
          if (accountIntent === "unlink") {
            const { data: removed, error } = await db.rpc("whatsapp_unlink_identity", {
              _wa_phone: incoming.from,
            });
            if (error) throw error;
            log("account_link", { outcome: removed ? "unlinked" : "not_linked" });
            await reply(say(removed ? "linkUnlinked" : "linkNotLinked", answerLanguage), "reply");
            closeAccountFlow();
            await saveSession();
            continue;
          }

          // ── Deleting the account ─────────────────────────────────────────
          // Only for a number linked to the account by an emailed code, and
          // only after a typed word: the reason, then DELETE. The database
          // resolves the account from the number; nothing here ever holds an id.
          // Nothing about the sender or the reason is logged — outcomes only.
          if (accountIntent === "cancel_delete") {
            const { data: res, error } = await db.rpc("whatsapp_cancel_account_deletion", { _wa_phone: incoming.from });
            if (error) throw error;
            const r = res as { error?: string; cancelled?: boolean } | null;
            log("account_delete", { outcome: r?.error ?? (r?.cancelled ? "cancelled" : "none_pending") });
            await reply(
              say(r?.error === "not_linked" ? "deleteNotLinked" : r?.cancelled ? "deleteCancelled" : "deleteNothingPending", answerLanguage),
              "reply",
            );
            closeAccountFlow();
            await saveSession();
            continue;
          }

          if (accountIntent === "delete") {
            const { data: state, error } = await db.rpc("whatsapp_identity_state", { _wa_phone: incoming.from });
            if (error) throw error;
            if ((state as { linked?: boolean } | null)?.linked !== true) {
              log("account_delete", { outcome: "not_linked" });
              await reply(say("deleteNotLinked", answerLanguage), "reply");
              closeAccountFlow();
              await saveSession();
              continue;
            }
            enterAccountStep(DELETE_CONFIRM_STEP);
            await replyAccount("confirm", say("deleteAskConfirm", answerLanguage), "reply");
            await saveSession();
            continue;
          }

          if (accountStep === DELETE_CONFIRM_STEP) {
            if (isDeleteConfirmation(questionText)) {
              enterAccountStep(DELETE_REASON_STEP);
              await replyAccount("reason", say("deleteAskReason", answerLanguage), "reply");
              await saveSession();
              continue;
            }
            log("account_delete", { outcome: "not_confirmed" });
            await reply(say("deleteStopped", answerLanguage), "reply");
            closeAccountFlow();
            await saveSession();
            continue;
          }

          if (accountStep === DELETE_REASON_STEP) {
            const { data: res, error } = await db.rpc("whatsapp_request_account_deletion", {
              _wa_phone: incoming.from,
              _reason_code: "other",
              _reason_text: readDeleteReasonText(questionText),
            });
            if (error) throw error;
            const r = res as { error?: string; purge_after?: string; email?: string; already?: boolean } | null;
            log("account_delete", { outcome: r?.error ?? (r?.already ? "already" : "requested") });
            closeAccountFlow();
            if (r?.error || !r?.purge_after) {
              await reply(say(r?.error === "staff_account" ? "deleteStaff" : "deleteNotLinked", answerLanguage), "reply");
              await saveSession();
              continue;
            }
            await replyAccount(
              "done",
              say("deleteDone", answerLanguage).replace("{date}", r.purge_after.slice(0, 10)),
              "reply",
            );
            await saveSession();
            // After the reply, like the link code: the slow part never delays it.
            if (r.already === false && r.email) {
              const n = supportNotice({
                email: r.email, reasonCode: "other", reasonText: readDeleteReasonText(questionText),
                channel: "whatsapp", purgeAfter: r.purge_after,
              });
              await sendSupportMail(SUPPORT_INBOX, n.subject, n.html, r.email);
              const rc = userReceipt({ purgeAfter: r.purge_after });
              await sendSupportMail(r.email, rc.subject, rc.html);
            }
            continue;
          }

          // The code, while one is outstanding. Read before the intents so that
          // six digits mean the code they were just sent and nothing else.
          if (accountStep === ACCOUNT_CODE_STEP) {
            const typed = readLinkCode(questionText);
            if (typed) {
              const { data: verdict, error } = await db.rpc("whatsapp_link_confirm", {
                _wa_phone: incoming.from,
                _code_hash: await hashLinkCode(typed, appSecret ?? ""),
              });
              if (error) throw error;
              log("account_link", { outcome: String(verdict) });

              if (verdict === "verified") {
                closeAccountFlow();
                await reply(say("linkVerified", answerLanguage), "reply");
                // The error is checked, and that is the whole point of the
                // line. A failed lookup returns no rows, and no rows formats
                // as "there are no orders on your account yet" — which is a
                // confident, wrong answer to somebody who has just proved the
                // account is theirs and is waiting to hear where their parcel
                // is. A failure has to read as a failure.
                const { data: orders, error: lookupError } = await db.rpc("whatsapp_recent_orders", {
                  _wa_phone: incoming.from,
                  _limit: ORDER_PAGE,
                });
                if (lookupError) throw lookupError;
                await reply(formatOrders({ language: answerLanguage, orders: readOrders(orders) }), "reply");
                await saveSession();
                continue;
              }
              if (verdict === "invalid") {
                // The count comes from the database rather than from a counter
                // held here: two deliveries of the same wrong code arriving at
                // once must not spend two of the five tries and report three.
                const { data: state } = await db.rpc("whatsapp_identity_state", {
                  _wa_phone: incoming.from,
                });
                const left = Number((state as { attempts_left?: number } | null)?.attempts_left ?? 0);
                await reply(
                  say("linkCodeWrong", answerLanguage).replace("{n}", String(Math.max(0, left))),
                  "reply",
                );
                await saveSession();
                continue;
              }
              closeAccountFlow();
              await reply(
                say(
                  verdict === "expired"
                    ? "linkCodeExpired"
                    : verdict === "locked"
                    ? "linkCodeLocked"
                    : "linkNoCodePending",
                  answerLanguage,
                ),
                "reply",
              );
              await saveSession();
              continue;
            }
            // Not a code and not an account request: they have moved on. The
            // flow closes quietly and the message is answered by whoever would
            // have answered it anyway — being nagged for a code you have
            // decided not to use is how a feature becomes a trap.
            if (!accountIntent) {
              closeAccountFlow();
              await saveSession();
            }
          }

          if (accountStep === ACCOUNT_EMAIL_STEP && !accountIntent) {
            const address = normaliseEmail(questionText);
            if (!address) {
              // Only a message that was *trying* to be an address is corrected.
              // Anything else means they are talking about something else now.
              if ((questionText ?? "").includes("@")) {
                await reply(say("emailInvalid", answerLanguage), "reply");
                await saveSession();
                continue;
              }
              closeAccountFlow();
              await saveSession();
            } else {
              if (!Deno.env.get("RESEND_API_KEY")) {
                console.error("[whatsapp] account link asked for, but no email provider is configured");
                await reply(featureErrorNotice(answerLanguage), "unsupported");
                closeAccountFlow();
                await saveSession();
                continue;
              }

              const code = generateLinkCode();
              const { data: outcome, error } = await db.rpc("whatsapp_link_request", {
                _wa_phone: incoming.from,
                _email: address,
                _code_hash: await hashLinkCode(code, appSecret ?? ""),
                _ttl_minutes: LINK_CODE_TTL_MINUTES,
              });
              if (error) throw error;
              const status = String((outcome as { status?: string } | null)?.status ?? "sent");
              const deliver = (outcome as { deliver?: boolean } | null)?.deliver === true;
              log("account_link", { outcome: status });

              if (status === "sent" || status === "cooldown") enterAccountStep(ACCOUNT_CODE_STEP);
              else closeAccountFlow();

              await reply(
                say(
                  status === "cooldown"
                    ? "linkCooldown"
                    : status === "throttled"
                    ? "linkThrottled"
                    : status === "already_linked"
                    ? "linkAlreadyLinked"
                    : "linkCodeSent",
                  answerLanguage,
                ),
                "reply",
              );
              await saveSession();

              // Sent after the reply, deliberately. The sender is told the same
              // sentence whether or not there is an account behind the address,
              // and doing the slow part afterwards keeps the *timing* the same
              // too — a reply that arrives late for real accounts and quickly
              // for the rest would answer the question these words refuse to.
              if (status === "sent" && deliver) {
                await sendLinkCodeEmail({ to: address, code, language: answerLanguage });
              }
              continue;
            }
          }

          if (accountIntent === "link" || accountIntent === "orders") {
            const { data: state, error } = await db.rpc("whatsapp_identity_state", {
              _wa_phone: incoming.from,
            });
            if (error) throw error;
            const linked = (state as { linked?: boolean } | null)?.linked === true;

            if (linked && accountIntent === "link") {
              await reply(say("linkAlreadyLinked", answerLanguage), "reply");
              closeAccountFlow();
              await saveSession();
              continue;
            }

            if (linked) {
              const { data: orders, error: lookupError } = await db.rpc("whatsapp_recent_orders", {
                _wa_phone: incoming.from,
                _limit: ORDER_PAGE,
              });
              if (lookupError) throw lookupError;
              closeAccountFlow();
              await reply(formatOrders({ language: answerLanguage, orders: readOrders(orders) }), "reply");
              await saveSession();
              continue;
            }

            enterAccountStep(ACCOUNT_EMAIL_STEP);
            await reply(say("linkAskEmail", answerLanguage), "reply");
            await saveSession();
            continue;
          }
        } catch (e) {
          // Nothing about the failure reaches the sender, and nothing about the
          // sender reaches the log: no address, no code, no order.
          console.error("[whatsapp] account link failed:", describeError(e));
          log("feature_error", { node: ACCOUNT_FEATURE });
          await reply(featureErrorNotice(answerLanguage), "unsupported");
          closeAccountFlow();
          await saveSession();
          continue;
        }
      }

      // A sender the subscription gate let through only to link an account
      // goes no further than the account flow: nothing below may run for them.
      if (gateAccountOnly) {
        await saveSession();
        continue;
      }

      // ── A request to the desk: a trip, or a product from a global store ──
      //
      // Two routes, as on the website: the sender books or orders it themselves
      // (the official links are sent here from the same directory the site
      // shows), or the Visionex team does it. The second files the same
      // `service_requests` row the website's /travel and /global-shopping pages
      // file, so the desk works one queue. Nothing is booked, ordered or charged
      // here, and no card or passport number is asked for. The sender is known
      // by the number the message came from; no account is needed.
      //
      // Placed after the engine so `#` and the session timeout cancel the
      // question like any other pending one.
      const deskStep = session.step === TRAVEL_ROUTE_STEP || session.step === TRAVEL_DETAILS_STEP
        ? session.step
        : null;
      const deskAsked = !aiFocused && !deskStep ? parseDeskKind(questionText) : null;

      if (!humanOwnsThis && (deskStep || deskAsked)) {
        const closeDeskFlow = () => {
          session = { ...session, feature: null, step: null, pending: null };
        };
        const enterDeskStep = (step: string, kind: ReturnType<typeof parseDeskKind>) => {
          session = {
            ...session,
            feature: featureFor(kind ?? "flights"),
            path: ["main", "bazaar", featureFor(kind ?? "flights")],
            step,
            pending: { operation: step, startedAt: new Date().toISOString(), context: { kind } },
          };
        };
        const remembered = (session.pending?.context as { kind?: unknown } | null | undefined)?.kind;
        const kind = deskStep ? (isDeskKind(remembered) ? remembered : null) : deskAsked;

        try {
          if (!kind) {
            closeDeskFlow();
            await saveSession();
            continue;
          }
          if (!featureOn(featureFor(kind))) {
            await reply(say("unavailable", answerLanguage), "unsupported");
            closeDeskFlow();
            await saveSession();
            continue;
          }
          const routeKey = kind === "shop" ? "shopRoute" : "travelRoute";
          const askKey = kind === "shop" ? "shopAsk" : "travelAsk";

          if (!deskStep) {
            // An opening message that already carries the whole request goes
            // to the team; otherwise the sender chooses a route first.
            const upFront = looksLikeItinerary(questionText) ? readDetails(questionText) : null;
            if (!upFront) {
              enterDeskStep(TRAVEL_ROUTE_STEP, kind);
              await reply(say(routeKey, answerLanguage), "reply");
              await saveSession();
              continue;
            }
            await fileDeskRequest(kind, upFront);
            continue;
          }

          if (deskStep === TRAVEL_ROUTE_STEP) {
            const choice = parseRouteChoice(questionText);
            if (choice === "direct") {
              const heading = say(kind === "shop" ? "shopDirect" : "travelDirect", answerLanguage);
              closeDeskFlow();
              await reply(heading + "\n" + directLinks(kind), "reply");
            } else if (choice === "staff") {
              enterDeskStep(TRAVEL_DETAILS_STEP, kind);
              await reply(say(askKey, answerLanguage), "reply");
            } else {
              await reply(say(routeKey, answerLanguage), "reply");
            }
            await saveSession();
            continue;
          }

          const details = readDetails(questionText);
          if (!details) {
            await reply(say("travelTooShort", answerLanguage), "reply");
            await saveSession();
            continue;
          }
          await fileDeskRequest(kind, details);
          continue;
        } catch (e) {
          // Neither the details nor the number reach the log.
          console.error("[whatsapp] desk request failed:", describeError(e));
          log("feature_error", { node: kind ? featureFor(kind) : "services.travel" });
          await reply(featureErrorNotice(answerLanguage), "unsupported");
          closeDeskFlow();
          await saveSession();
          continue;
        }

        async function fileDeskRequest(filed: NonNullable<typeof kind>, details: string) {
          const profile = readProfile(incoming.from, existing as Record<string, unknown> | null);
          const { error } = await db.from("service_requests").insert(
            buildTravelRequest({
              domain: filed,
              details,
              phone: incoming.from,
              name: profile.fullName,
              email: profile.email,
            }),
          );
          if (error) throw error;
          log("travel", { outcome: "filed", kind: filed });
          closeDeskFlow();
          await reply(say(filed === "shop" ? "shopFiled" : "travelFiled", answerLanguage), "reply");
          await saveSession();
        }
      }

      // ── The news ──────────────────────────────────────────────────────
      //
      // Reached by the menu row, by typing «الأخبار» or "news", and by a voice
      // note saying either — `questionText` is already a transcript by here.
      // The words are matched whole against a short cap, so "I saw the news
      // about my order" is a support message and stays one.
      // ── What is in this medicine ───────────────────────────────────────
      //
      // Two public sources, neither of which takes a key: openFDA for the text
      // of the approved label, and RxNav to rescue a misspelling before giving
      // up. Reached with `questionText`, so it works spoken — which for
      // somebody holding a box they cannot read is the whole point.
      const medicineAsk = !humanOwnsThis && !aiFocused && featureOn("health.medicine")
        ? parseMedicineRequest(questionText)
        : null;

      /**
       * The leaflet, when there is one.
       *
       * ── Why a miss is no longer the end of the message ────────────────────
       *
       * openFDA holds *US* labels. Half of what somebody in the region is
       * holding is not in it under the name on the box, and the answer to that
       * used to be «تحقق من الاسم» — check the spelling — which told a sender
       * whose spelling was perfectly correct that they had got it wrong, and
       * ended the conversation there.
       *
       * So a miss now falls through instead of replying. The message carries on
       * to the assistant, which knows what paracetamol is, and the sender gets
       * an answer about their medicine rather than a correction about their
       * typing. Nothing is spent on the miss: `maySpend` is a check, and
       * `spent` is only ever called after an answer.
       */
      if (medicineAsk) {
        if (!medicineAsk.name) {
          // Found the feature, has not said what they want yet.
          await reply(say("medicineWhich", answerLanguage), "reply");
          continue;
        }
        // A provider renders the leaflet into the sender's language below, so
        // this is a paid operation and is gated like the others.
        if (!(await maySpend())) continue;

        const label = await lookupMedicine(medicineAsk.name);
        if (label === "unavailable") {
          log("medicine", { outcome: "unavailable" });
          await reply(say("medicineUnavailable", answerLanguage), "unsupported");
          continue;
        }
        if (!label) {
          // Silent on purpose: the assistant answers this message below, and a
          // "check the spelling" in front of a good answer reads as the
          // assistant contradicting itself.
          log("medicine", { outcome: "not_found" });
        } else {
          // The leaflet is English. Rendering it into the reader's language is
          // the difference between a service and a curiosity for this audience,
          // and the prompt is a list of things the model may not do — the dose
          // it must not invent, the advice it must not add, the warning it must
          // not soften.
          const rendered = await askAssistant(
            {
              // The whole instruction, and no conversation: this is a rendering
              // job, not a turn of the thread. Replaying history here would let
              // an earlier message change what a leaflet says.
              systemParts: [renderPrompt(LANGUAGE_ENDONYM[answerLanguage])],
              question: sourceBlock(label),
              maxTokens: 700,
            },
            chainProvider(),
          );

          // The disclaimer is added here, by code. Not asked of the model, so no
          // rendering can drop it, shorten it or bury it.
          //
          // A provider that failed falls back to the label's own English rather
          // than to nothing: somebody holding a box wants the warnings even in a
          // language they read slowly, and the disclaimer below still applies.
          const answered = rendered.status === "answered" && rendered.text.trim().length > 0;
          const body = answered
            ? `${medicineHeading(label)}\n\n${rendered.text.trim()}`
            : `${medicineHeading(label)}\n\n${sourceBlock(label)}`;

          if (answered) await spent("ai");
          log("medicine", {
            outcome: answered ? "answered" : "untranslated",
            chars: body.length,
          });
          await reply(withDisclaimer(body, answerLanguage), "reply");
          continue;
        }
      }

      // `parseNewsAsk` reads the same request `parseNewsRequest` did and also
      // reads which section it named, so «أهم الأخبار التقنية» is answered with
      // technology headlines rather than with whatever was newest.
      const newsAsk = !humanOwnsThis && !aiFocused ? parseNewsAsk(questionText) : null;
      if (newsAsk && featureOn("news")) {
        // A subscriber who chose WhatsApp gets the day's bulletin, once a day,
        // when they ask for it. Anyone else gets the headlines as before.
        if (await deliverDailyDigest()) continue;
        await showNews({ category: newsAsk.category });
        continue;
      }

      // ── The Service Center ─────────────────────────────────────────────
      //
      // The name of the directory, typed or spoken, opens it — the same door
      // the menu row is. Only the name: `parseServicesRequest` matches the
      // whole message against a short cap, so "your delivery service lost my
      // parcel" stays a support message and is not answered with a catalogue.
      //
      // What somebody *needs* is not matched here. That is a search, and it
      // belongs inside the feature where a miss can say so, rather than out
      // here where every unmatched sentence in the conversation would have to
      // be tested against fifty-five services first.
      // ── The Arcade ─────────────────────────────────────────────────────
      //
      // The name of the section, typed or spoken, opens it — the same door the
      // menu row is. Only the name: `parseGamesRequest` matches the whole
      // message against a short cap, so "the delivery game you are playing with
      // my order" stays a complaint and is not answered with a games menu.
      if (
        !humanOwnsThis && !aiFocused && parseGamesRequest(questionText) &&
        featureOn("explore.games")
      ) {
        log("games", { outcome: "categories" });
        await sendGameCategories(delivery, 0, answerLanguage);
        // Left standing in the Arcade, so the next thing they type is read as
        // the name of a game rather than as a question for the model.
        session = enter(session, "explore.games");
        await saveSession();
        continue;
      }

      if (
        !humanOwnsThis && !aiFocused && parseServicesRequest(questionText) &&
        featureOn("explore.services")
      ) {
        log("services", { outcome: "hubs" });
        await sendServiceHubs(delivery, answerLanguage);
        // Left standing in the directory, so the next thing they type is read
        // as "find me one of these" rather than as a question for the model.
        session = enter(session, "explore.services");
        await saveSession();
        continue;
      }

      // ── The children's stories ─────────────────────────────────────────
      //
      // Reached with `questionText`, so «قصص» spoken into a voice note works
      // the same as «قصص» typed — which for a parent holding a phone and a
      // child is the difference between a feature and a demo.
      if (!humanOwnsThis && !aiFocused && parseKidsRequest(questionText) && featureOn("kids")) {
        await showStories();
        continue;
      }

      // ── Where am I, what's around me, what's the weather ───────────────
      //
      // Placed ahead of the visual-assistance modes on purpose. "وين أقرب
      // صيدلية" and "وين مفاتيحي" both open with وين, and only the second is
      // waiting for a photograph — matching the more specific phrase first is
      // what stops "where's the nearest pharmacy" arming the camera and then
      // sitting there for ten minutes waiting for a picture that never comes.
      //
      // Reached with `questionText`, so every one of these works spoken: a
      // voice note has already become text by this point, which for this
      // audience is the difference between a feature and a demo.

      /** The pin on file, if it is recent enough to still be where they are. */
      const rememberedLocation = (() => {
        const at = existing?.last_location_at
          ? Date.parse(existing.last_location_at as string)
          : 0;
        const latitude = existing?.last_latitude as number | null | undefined;
        const longitude = existing?.last_longitude as number | null | undefined;
        if (!at || Date.now() - at > LOCATION_TTL_MS) return null;
        if (!isUsableCoordinate(latitude, longitude)) return null;
        return {
          latitude: latitude as number,
          longitude: longitude as number,
          label: (existing?.last_place as string | null) ?? null,
        };
      })();

      if (asksWhereAmI(questionText) && !humanOwnsThis && !aiFocused && featureOn("services.where")) {
        if (!rememberedLocation) {
          await reply(locationNeededNotice(answerLanguage), "reply");
          continue;
        }
        // The cached label is why the pin's words were stored at all: asking
        // again should not cost a second round trip to a map service.
        const place = rememberedLocation.label
          ? { locality: null, city: rememberedLocation.label, region: null, country: null }
          : await viaCache(
            reverseKey(rememberedLocation.latitude, rememberedLocation.longitude, answerLanguage),
            "reverse",
            async () => (await reverseGeocode(rememberedLocation.latitude, rememberedLocation.longitude, answerLanguage, { relay: reverseViaProcessor }))
              ?? nearestLocalCity(service(), rememberedLocation.latitude, rememberedLocation.longitude, answerLanguage),
          );
        // As with a fresh pin: the coordinates are on file and exact, so an
        // unnameable place is still an answerable question.
        await reply(
          formatWhereYouAre({
            language: answerLanguage,
            place: place ?? { locality: null, city: null, region: null, country: null },
            latitude: rememberedLocation.latitude,
            longitude: rememberedLocation.longitude,
          }),
          "reply",
        );
        continue;
      }

      // "Where is my file?" while a conversion is queued, running or has failed:
      // answered from the job itself. The assistant used to take this question
      // and ask the sender to send the picture again.
      if (!incoming.media && !humanOwnsThis && asksAboutFile(questionText)) {
        const { data: latest } = await db
          .from("whatsapp_media_jobs")
          .select("status")
          .eq("conversation_id", conversationId)
          .gte("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const asked = latest?.status === "queued" || latest?.status === "running"
          ? queuedNotice(answerLanguage)
          : latest?.status === "failed"
          ? failedNotice(answerLanguage)
          : null;
        if (asked) {
          await reply(asked, "reply");
          log("media_job", { outcome: "status_asked", status: latest?.status });
          continue;
        }
      }

      // "Make it Word" after a document was shared in an earlier message.
      // Short text only, so an ordinary message never costs a lookup.
      if (
        !incoming.media && !humanOwnsThis && !aiFocused && featureOn("services.convert") &&
        questionText.trim() && questionText.trim().length <= 80 && !asksToConvert(questionText)
      ) {
        const { data: recent } = await db
          .from("whatsapp_recent_documents")
          .select("media_id, mime_type, filename, updated_at")
          .eq("conversation_id", conversationId)
          .maybeSingle();
        const fresh = recent && Date.now() - new Date(recent.updated_at).getTime() < 7 * 24 * 60 * 60 * 1000;
        const recentSource = fresh ? docSourceFormat({ mimeType: recent.mime_type, filename: recent.filename }) : null;
        const followUp = recentSource ? parseDocConvertRequest({ text: questionText, source: recentSource }) : null;
        if (recent && followUp) {
          const { error: queueError } = await db.from("whatsapp_media_jobs").insert({
            conversation_id: conversationId,
            wa_message_id: incoming.messageId,
            target: followUp.target,
            options: { from: followUp.from },
            source_media_id: recent.media_id,
            source_mime: recent.mime_type ?? null,
            source_filename: recent.filename ?? null,
            language: answerLanguage,
            spoken_input: spokenInput,
          });
          if (queueError && queueError.code !== "23505") {
            console.error("[whatsapp] could not queue a document conversion:", describeError(queueError));
            await reply(featureErrorNotice(answerLanguage), "unsupported");
            continue;
          }
          await replyWith(false, queuedNotice(answerLanguage), "reply");
          log("media_job", { outcome: "queued", target: followUp.target, kind: "document_followup" });
          EdgeRuntime.waitUntil(drainOneMediaJob());
          continue;
        }
      }

      // Asking for the feature with nothing attached — the menu row, typed or
      // tapped. The file is the input and it arrives as its own message, so the
      // only useful answer is to say what to send and how to say it.
      if (asksToConvert(questionText) && !humanOwnsThis && !aiFocused && featureOn("services.convert")) {
        await reply(say("convertSendFile", answerLanguage), "reply");
        continue;
      }

      // One word is a request.
      //
      // A sender who has shared a pin and types "صيدلية" is asking for the
      // nearest one. Nothing recognised that: it matched no location pattern,
      // reached the assistant, and the assistant offered directions it has no
      // way to give. Answering it here is what stops a model apologising for a
      // capability this system actually has.
      // ── Emergency ──────────────────────────────────────────────────────
      //
      // The same map, asked a narrower question, said in a different voice.
      // Somebody typing «طوارئ» is not browsing: they are not choosing between
      // a pharmacy and a café, they may be dictating into a phone they cannot
      // see, and they may be doing it for somebody else. So the category is
      // fixed to hospitals, the sentence about calling comes *before* the list
      // rather than after it, and a missing pin is answered with urgency rather
      // than with the ordinary request to share one.
      const emergency = !humanOwnsThis && !aiFocused &&
        featureOn("health.emergency") && asksForEmergencyCare(questionText);

      // What the question names: a category the map can be asked for
      // precisely, the sender's own words for anything else ("محل ألعاب",
      // "toy shop"), or neither — a browse. Null when it is not a nearby
      // question at all, which leaves "أقرب طريقة لـ…" to the assistant.
      const nearbyRequest = emergency
        ? { category: EMERGENCY_CATEGORY, query: null }
        : humanOwnsThis || aiFocused
        ? null
        : parseNearbyRequest(questionText, answerLanguage);
      const nearbyCategory = nearbyRequest?.category ?? null;
      const nearbyQuery = nearbyRequest?.query ?? null;

      const asksNearby = nearbyRequest !== null;
      if (
        asksNearby && !humanOwnsThis && !aiFocused &&
        featureOn(emergency ? "health.emergency" : "services.nearby")
      ) {
        if (!rememberedLocation) {
          await reply(
            emergency ? say("emergencyNeedsLocation", answerLanguage) : locationNeededNotice(answerLanguage),
            "reply",
          );
          continue;
        }

        // Before the lookup, not after it. The map can be slow or unreachable,
        // and the one sentence that might matter more than the list must not be
        // the thing that fails to arrive.
        if (emergency) await reply(say("emergencyCallFirst", answerLanguage), "reply");
        const nearby = nearbyQuery
          ? await viaCache(
            nearbyKey(
              rememberedLocation.latitude,
              rememberedLocation.longitude,
              answerLanguage,
              SEARCH_RADIUS_M,
              // The words themselves are part of the answer, so part of the key —
              // folded, so "Hotel" and "hotel " are one entry.
              `q:${nearbyQuery.toLowerCase().replace(/s+/g, " ").trim().slice(0, 60)}`,
            ),
            "nearby",
            () => searchNearby(
              rememberedLocation.latitude,
              rememberedLocation.longitude,
              answerLanguage,
              nearbyQuery,
            ),
          )
          : await viaCache(
            nearbyKey(
              rememberedLocation.latitude,
              rememberedLocation.longitude,
              answerLanguage,
              NEARBY_RADIUS_M,
              nearbyCategory,
            ),
            "nearby",
            () => fetchNearby(
              rememberedLocation.latitude,
              rememberedLocation.longitude,
              answerLanguage,
              nearbyCategory,
              // Overpass refuses Supabase's network; Visionex's server asks for us.
              { relay: (query) => overpassViaProcessor(query) },
            ),
          );
        // `null` is a failed lookup; `[]` is a genuinely unmapped area. Telling
        // somebody standing outside a pharmacy that nothing is near them is
        // false in a way they cannot check for themselves.
        if (nearby === null) {
          await reply(geocodeUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }

        // Nothing mapped by those words. "Nothing near you" would be a guess
        // about a word the map may simply not know, so the question goes on to
        // the assistant, which can still say something useful about it.
        const fallThrough = nearbyQuery !== null && nearby.length === 0;
        if (fallThrough) {
          log("nearby", { outcome: "search_empty" });
        } else {
          const written = formatNearby({
            language: answerLanguage,
            origin: rememberedLocation,
            places: nearby,
            ...(emergency ? { heading: `🚨 ${say("emergencyHeading", answerLanguage)}` } : {}),
          });

          // Each place is a row now, and tapping one sends its pin. The bullets
          // stay as the text twin, so a voice sender hears the same list and a
          // client that refuses interactive messages still gets the answer.
          const list = nearbyMessage({
            language: answerLanguage,
            heading: say(emergency ? "emergencyHeading" : "nearbyHeading", answerLanguage),
            places: nearby.map((found) => ({
              id: placeRowId(found),
              title: found.name,
              description: nearbyRowSubtitle({
                language: answerLanguage,
                origin: rememberedLocation,
                place: found,
              }),
            })),
          });

          if (list) {
            await reply(written, "reply");
            await sendChoices(list, "reply");
            if (emergency) log("emergency", { outcome: "listed", count: nearby.length });
          } else {
            // Nothing mapped out here. `formatNearby` already says so truthfully,
            // and an empty list under it would say it a second time with nothing
            // to tap.
            await reply(written, "unsupported");
          }
          continue;
        }
      }

      // A tapped place: send where it is, which is the part a list of names
      // could not do. The sender's own maps application navigates from a
      // location message — this channel has no route of its own to offer.
      const tappedPlace = humanOwnsThis ? null : parsePlaceSelection(incoming.selection);
      if (tappedPlace && featureOn("services.nearby")) {
        if (token && phoneNumberId) {
          const sent = await sendWhatsAppLocation({
            phoneNumberId,
            token,
            to: incoming.from,
            latitude: tappedPlace.latitude,
            longitude: tappedPlace.longitude,
            // The row's own title, which is the name the sender just read.
            name: questionText.trim() || undefined,
          });
          // No `medium`: that column records whether a reply was written or
          // spoken, and a pin is neither.
          if (sent) {
            await db.from("whatsapp_messages").insert({
              conversation_id: conversationId,
              direction: "outbound",
              body: `[location] ${questionText.trim()}`.trim(),
              kind: "reply",
            });
          } else {
            await reply(geocodeUnavailableNotice(answerLanguage), "unsupported");
          }
          log("place_pin", { outcome: sent ? "sent" : "rejected" });
        }
        continue;
      }

      // ── IVX — learning ─────────────────────────────────────────────────
      //
      // The engine is in the database, so this branch is four calls and the
      // wording around them: a question answered here and a lesson finished on
      // the website are one student's progress, because they are literally the
      // same rows.
      //
      // Placed before the plan and location questions because a learner with a
      // question open is answering it — "3/4" and "b" are answers, not
      // requests for anything else. The open-question check inside
      // `ivx_wa_submit_answer` is what makes that safe: with nothing open, an
      // answer-shaped message falls through to everything below.
      const ivxIntent = !humanOwnsThis && !aiFocused && featureOn("academy")
        ? parseIvxIntent(questionText)
        : null;

      const ivxOpen = !humanOwnsThis && !aiFocused && featureOn("academy")
        ? (await db.rpc("ivx_wa_open", { _wa_phone: incoming.from })).data as
            { open?: boolean; options?: Array<{ id?: string; label?: string }> } | null
        : null;

      if (ivxIntent === "progress") {
        const { data } = await db.rpc("ivx_wa_progress", {
          _wa_phone: incoming.from, _language: answerLanguage,
        });
        const payload = data as { ok?: boolean } | null;
        await reply(
          payload?.ok
            ? formatIvxProgress(payload as Parameters<typeof formatIvxProgress>[0], answerLanguage)
            : ivxNotLinkedNotice(answerLanguage),
          payload?.ok ? "reply" : "unsupported",
        );
        continue;
      }

      if (ivxIntent === "hint" && ivxOpen?.open) {
        const { data } = await db.rpc("ivx_wa_hint", {
          _wa_phone: incoming.from, _language: answerLanguage,
        });
        const payload = data as { ok?: boolean; hint?: string } | null;
        if (payload?.ok && payload.hint) {
          await reply(`💡 ${payload.hint}`, "reply");
          continue;
        }
      }

      // ── "Why?" ─────────────────────────────────────────────────────────
      //
      // The one IVX branch that reaches a model. Everything else here is a
      // database answer, but "I don't understand" has no stored answer — the
      // stored explanation answers the question the author imagined, not the
      // one this student is actually stuck on.
      //
      // What the model is told comes entirely from `ivx_wa_tutor_brief`, which
      // decides in SQL whether this is a question still being worked on (no
      // answer in the brief at all) or one already answered (explain freely).
      // The webhook does not make that call and cannot override it.
      if (ivxIntent === "explain") {
        const { data } = await db.rpc("ivx_wa_tutor_brief", {
          _wa_phone: incoming.from, _language: answerLanguage,
        });
        const brief = data as IvxTutorBrief | null;

        if (brief?.ok && brief.question_id) {
          // Tutoring reaches a provider, so it costs an allowance unit like
          // any other answer. Checked before the ask and recorded after it,
          // so a provider failure never charges anybody.
          if (!(await maySpend())) continue;

          const priorTurns = (
            (await db.rpc("ivx_wa_tutor_history", {
              _wa_phone: incoming.from, _question_id: brief.question_id, _limit: 8,
            })).data as { turns?: Array<{ role?: string; body?: string }> } | null
          )?.turns ?? [];

          const tutored = await askAssistant(
            {
              systemParts: [ivxTutorDirective(brief, answerLanguage)],
              turns: priorTurns.map((turn) => ({
                role: turn.role === "tutor" ? "assistant" as const : "user" as const,
                content: turn.body ?? "",
              })).filter((turn) => turn.content),
              question: questionText,
              maxTokens: 400,
            },
            chainProvider(),
          );

          if (tutored.status === "answered") {
            log("ivx", { outcome: "tutored", provider: tutored.provider, ms: tutored.ms });
            // Both turns, so the next "why?" continues the conversation
            // instead of restarting it — and so the same thread is there on
            // the website.
            await db.rpc("ivx_wa_tutor_log", {
              _wa_phone: incoming.from, _question_id: brief.question_id,
              _role: "student", _body: questionText,
            });
            await db.rpc("ivx_wa_tutor_log", {
              _wa_phone: incoming.from, _question_id: brief.question_id,
              _role: "tutor", _body: tutored.text,
            });
            await spent("ai");
            await reply(tutored.text, "reply");
            continue;
          }

          // A provider failure here is not a dead end: the stored explanation
          // for a question they have already answered is still worth having.
          log("ivx", { outcome: "tutor_failed" });
          if (brief.mode === "explain" && brief.explanation) {
            await reply(brief.explanation, "reply");
            continue;
          }
          await reply(failureNotice(answerLanguage), "reply");
          continue;
        }

        if (brief?.reason === "not_linked") {
          await reply(ivxNotLinkedNotice(answerLanguage), "unsupported");
          continue;
        }
        // `nothing_open` falls through: with nothing to explain, "explain"
        // reads as "teach me something", which is what the branch below does.
      }

      if (ivxIntent === "start" || ivxIntent === "next"
          || (ivxIntent === "explain" && !ivxOpen?.open)) {
        const { data } = await db.rpc("ivx_wa_next_question", {
          _wa_phone: incoming.from,
          _subject: parseIvxSubject(questionText),
          _skill: null,
          _language: answerLanguage,
        });
        const payload = data as { ok?: boolean; reason?: string } | null;

        if (payload?.ok) {
          log("ivx", { outcome: "question" });
          await reply(
            formatIvxQuestion(payload as Parameters<typeof formatIvxQuestion>[0], answerLanguage),
            "reply",
          );
        } else if (payload?.reason === "not_linked") {
          // Progress has to belong to an account or it cannot follow somebody
          // to the site, so this is the one thing IVX asks for up front.
          await reply(ivxNotLinkedNotice(answerLanguage), "unsupported");
        } else {
          await reply(ivxNothingNotice(answerLanguage), "unsupported");
        }
        continue;
      }

      // A message that arrives while a question is open is an answer to it.
      if (ivxOpen?.open && questionText.trim() && ivxIntent !== "stop") {
        const { data } = await db.rpc("ivx_wa_submit_answer", {
          _wa_phone: incoming.from,
          _given: resolveIvxAnswer(questionText, ivxOpen.options ?? []),
          _hints: 0,
          _language: answerLanguage,
        });
        const payload = data as { ok?: boolean; correct?: boolean } | null;

        if (payload?.ok) {
          log("ivx", { outcome: payload.correct ? "correct" : "incorrect" });
          await reply(
            formatIvxResult(payload as Parameters<typeof formatIvxResult>[0], answerLanguage),
            "reply",
          );
          continue;
        }
      }

      // ── "What is my plan?" ─────────────────────────────────────────────
      //
      // Answered from the entitlement row rather than by the model. Asking a
      // language model how much allowance somebody has left would charge them
      // one of it to receive a guess.
      if (!humanOwnsThis && !aiFocused && asksAboutPlan(questionText) && featureOn("services.plan")) {
        await reply(planStatusNotice(answerLanguage, await entitlement()), "reply");
        continue;
      }

      // ── "Send me the location of X" ────────────────────────────────────
      //
      // Last of the three location questions, and the only one that needs no
      // pin: it answers from a name. Placed after "where am I" and "what's
      // nearby" because those are the more specific phrasings — "وين أقرب
      // صيدلية" is a nearby search, not a search for a business called
      // "أقرب صيدلية".
      //
      // The reply is a real pin rather than a maps link, which is the whole
      // point: a link asks somebody to leave WhatsApp and find a button on a
      // web page, and a pin opens in the navigation app they already know.
      const placeRequest = !humanOwnsThis && !aiFocused && featureOn("services.place")
        ? parseFindPlaceRequest(questionText)
        : null;

      if (placeRequest) {
        const found = await viaCache(
          geocodeKey(placeRequest, answerLanguage),
          "geocode",
          async () => (await lookupLocalPlace(service(), placeRequest, answerLanguage))
            ?? geocodePlace(placeRequest, answerLanguage),
        );

        if (!found) {
          await reply(placeLookupFailedNotice(answerLanguage, placeRequest), "unsupported");
          continue;
        }

        // The words first, then the pin. A location message carries a name and
        // an address and nothing else, so "400 m north of you" — the line that
        // decides whether somebody walks or calls a taxi — has to travel with
        // it rather than inside it.
        await reply(
          formatPlaceFound({
            language: answerLanguage,
            name: found.name,
            country: found.country,
            from: rememberedLocation,
            to: found,
          }),
          "reply",
        );

        if (token && phoneNumberId) {
          const sent = await sendWhatsAppLocation({
            phoneNumberId,
            token,
            to: incoming.from,
            latitude: found.latitude,
            longitude: found.longitude,
            name: found.name,
            address: found.country ?? undefined,
          });
          // The pin belongs in the transcript too, or the person who takes the
          // conversation over cannot see what the sender was sent.
          if (sent) {
            // No `medium`. That column records whether a reply was written or
            // spoken, and a pin is neither — it is a location message, and the
            // policy that chooses between text and voice never ran for it.
            // Null is the honest value, and it keeps `replyMedium` the only
            // thing in this file that decides a medium.
            await db.from("whatsapp_messages").insert({
              conversation_id: conversationId,
              direction: "outbound",
              body: `[location] ${found.name}`,
              kind: "reply",
            });
          }
          log("place_pin", { outcome: sent ? "sent" : "rejected" });
        }
        continue;
      }

      const weatherRequest = parseWeatherRequest(questionText);
      if (weatherRequest && !humanOwnsThis && !aiFocused && featureOn("services.weather")) {
        let latitude: number;
        let longitude: number;
        let placeName: string;

        if (weatherRequest.place) {
          const geocoded = await viaCache(
            geocodeKey(weatherRequest.place, answerLanguage),
            "geocode",
            async () => (await lookupLocalPlace(service(), weatherRequest.place as string, answerLanguage))
              ?? geocodePlace(weatherRequest.place as string, answerLanguage),
          );
          if (!geocoded) {
            await reply(placeNotFoundNotice(answerLanguage, weatherRequest.place), "unsupported");
            continue;
          }
          latitude = geocoded.latitude;
          longitude = geocoded.longitude;
          placeName = geocoded.name;
        } else if (rememberedLocation) {
          latitude = rememberedLocation.latitude;
          longitude = rememberedLocation.longitude;
          placeName = rememberedLocation.label ?? "";
        } else {
          // No city named and no pin on file. Asking is the only honest move:
          // a forecast for the wrong continent reads exactly like a right one.
          await reply(weatherNeedsPlaceNotice(answerLanguage), "reply");
          continue;
        }

        const reading = await viaCache(
          weatherKey(latitude, longitude, Date.now()),
          "weather",
          () => fetchWeather(latitude, longitude),
        );
        if (!reading) {
          await reply(weatherUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }
        if (!placeName) {
          // A weather line needs a city, not a district, so the local index
          // answers first and the outside services only when it has no city
          // close enough.
          const place = await viaCache(
            // Its own cache entry: a city-only answer must never be served to
            // a pin that wants the district.
            `${reverseKey(latitude, longitude, answerLanguage)}:city`,
            "reverse",
            async () => (await nearestLocalCity(service(), latitude, longitude, answerLanguage))
              ?? reverseGeocode(latitude, longitude, answerLanguage, { relay: reverseViaProcessor }),
          );
          placeName = place ? shortPlaceLabel(place) : "";
        }
        await reply(
          formatWeather({
            language: answerLanguage,
            placeName: placeName || say("weatherHere", answerLanguage),
            current: reading.current,
            daily: reading.daily,
            includeForecast: weatherRequest.forecast,
          }),
          "reply",
        );
        continue;
      }

      // ── "100 USD to EUR", and "today's rates" ─────────────────────────
      //
      // Typed anywhere, not only inside the finance row: asking what a hundred
      // dollars is in euros is the whole feature, and making somebody find the
      // row first would be the old sentence-and-a-link again. The parser is
      // narrow on purpose (an amount and two real currencies), so ordinary talk
      // about money still reaches the assistant.
      const liveRequest = !humanOwnsThis && !aiFocused && featureOn("explore.finance")
        ? parseLiveRequest(questionText)
        : null;
      if (liveRequest) {
        const data = await fetchRates();
        const text = !data
          ? ratesUnavailable(answerLanguage)
          : liveRequest.kind === "board"
          ? formatBoard(answerLanguage, data)
          : formatConversion({ ...liveRequest, language: answerLanguage }, data)
            ?? liveSay("fxHint", answerLanguage);
        await reply(text ?? ratesUnavailable(answerLanguage), "reply");
        log("live_section", { reason: "finance", outcome: data ? liveRequest.kind : "unavailable" });
        continue;
      }

      // ── Visual assistance: the five modes ─────────────────────────────
      //
      // Reached with `questionText`, so it may be a transcribed voice note or
      // a menu row. Saying "read this" and then taking a photo is the flow
      // that actually works one-handed with a screen reader running — typing a
      // caption while aiming a camera is the step this audience can least
      // afford, and tapping row 4 is one step fewer still.
      const visionRequest = aiFocused || !featureOn("ocr") ? null : parseVisionMode(questionText);
      if (visionRequest) {
        // Translation is the one mode that does not need a picture: when the
        // text came with the request, answer it now rather than asking for a
        // photo that was never coming.
        if (visionRequest.mode === "translate" && visionRequest.inlineText) {
          try {
            const { result: stream } = await streamChatCompletionWithFallback({
              targets: getAssistant("whatsapp-support")?.targets ?? [],
              system: translateTextPrompt(LANGUAGE_ENDONYM[answerLanguage], visionRequest.target),
              messages: [{ role: "user", content: visionRequest.inlineText }],
              maxTokens: 700,
            });
            const translated = clampReply(await collectStream(stream));
            await reply(translated || failureNotice(answerLanguage), translated ? "reply" : "handover");
          } catch (e) {
            console.error("[whatsapp] translation failed:", describeError(e));
            await reply(failureNotice(answerLanguage), "handover");
          }
          continue;
        }

        await db
          .from("whatsapp_conversations")
          .update({
            pending_vision_mode: visionRequest.mode,
            pending_vision_target: visionRequest.target,
            pending_vision_at: new Date().toISOString(),
          })
          .eq("id", conversationId);
        await reply(awaitingImageNotice(answerLanguage, visionRequest.mode, visionRequest.target), "reply");
        continue;
      }

      // ── Buying and selling ────────────────────────────────────────────
      //
      // Placed after the visual modes so "دوّر على مفاتيحي" keeps meaning the
      // camera, and answered from the tables rather than the knowledge base
      // because embedded prose does not know today's price or whether a thing
      // is in stock — and a model asked anyway will supply both.
      // ── Something to listen to ──────────────────────────────────────
      //
      // Ahead of the bazaar on purpose: "play me some jazz" is a listening
      // request, and the shopping parser would otherwise take "jazz" for
      // something to sell. Only a confident one is answered here — a weak
      // guess falls through, the same rule the bazaar already follows.
      //
      // `radio_stations_public` is the anon-safe view: it excludes
      // `stream_url` by construction, so no station's stream can leave here
      // however this code changes. Playing happens on the Visionex page,
      // where the token flow and the subscription check live.
      // ── A song, by name ───────────────────────────────────────────────
      //
      // Ahead of the radio, and the two do not overlap by accident. The radio
      // answers a genre — "play me some music" — and this answers a title. The
      // parser is what separates them: the genre words are filler, so a request
      // that names nothing comes back empty and is left to the station search
      // below, exactly as before this existed.
      //
      // Somebody standing inside Songs is different again. They tapped the row
      // and were asked which one, so the next thing they type is the answer to
      // that question, trigger word or not: «أم كلثوم» is a search here and a
      // sentence about a singer anywhere else.
      const songsOpen = session.feature === "services.songs";
      const songQuery: string | null = aiFocused || !featureOn("services.songs")
        ? null
        : (() => {
          const parsed = parseSongRequest(questionText);
          if (songsOpen) return parsed ? parsed.query : (questionText ?? "").trim();
          return parsed && parsed.query ? parsed.query : null;
        })();

      if (songQuery !== null && !humanOwnsThis) {
        if (!songQuery) {
          // Named the feature without naming a song. The question is the
          // answer — and it says how to phrase the next message.
          log("songs", { outcome: "which" });
          await reply(say("songWhich", answerLanguage), "reply");
          await saveSession();
          continue;
        }
        try {
          const songs = await searchSongs(songQuery);
          if (songs.length === 0) {
            log("songs", { outcome: "empty" });
            await reply(say("songNone", answerLanguage), "unsupported");
            await saveSession();
            continue;
          }
          // Always a list, even for a single result: five performances of one
          // song is the ordinary case, and choosing is the sender's to do.
          log("songs", { outcome: "list", count: songs.length });
          await sendSongList(delivery, songs, answerLanguage);
          await saveSession();
          continue;
        } catch (e) {
          console.error("[whatsapp] song search failed:", describeError(e));
          log("songs", { outcome: "unavailable" });
          await reply(say("songUnavailable", answerLanguage), "unsupported");
          await saveSession();
          continue;
        }
      }

      // ── VisionTV ───────────────────────────────────────────────────────
      //
      // Ahead of the radio, and the order matters: «بث مباشر» and "live" belong
      // to television, and the radio's own intent list does not claim them, so
      // the two do not overlap. A message naming neither reaches neither.
      //
      // `tv_channels_public` is the anon-safe view — it excludes `stream_url`
      // by construction, so no channel's stream can leave here however this
      // code changes. Watching happens on the Visionex page, where the
      // subscription check and the stream token live.
      const tvRequest = aiFocused || !featureOn("listen.tv") ? null : parseTvRequest(questionText);
      if (tvRequest?.confident && !humanOwnsThis) {
        // Nothing to search for means nobody named a channel — they tapped
        // *Watch TV*, or said the word and nothing else. The old answer was the
        // five most featured channels on earth, which is a shelf, not a menu.
        // Categories are the question they can actually answer.
        if (tvRequest.terms.length === 0) {
          try {
            await showTvCategories();
            continue;
          } catch (e) {
            console.error("[whatsapp] tv categories failed:", describeError(e));
            log("tv", { outcome: "unavailable" });
            await reply(tvUnavailableNotice(answerLanguage), "unsupported");
            continue;
          }
        }
        try {
          // Terms are stripped of everything that is not a letter, a digit or a
          // space by `channelTerms`, which is what makes interpolating them
          // into a PostgREST filter safe.
          let query = db
            .from("tv_channels_public")
            .select("id, name, name_ar, description, description_ar, language, country, quality, is_featured");
          if (tvRequest.terms.length > 0) {
            query = query.or(
              tvRequest.terms
                .flatMap((term) => [
                  `name.ilike.%${term}%`,
                  `name_ar.ilike.%${term}%`,
                  `description.ilike.%${term}%`,
                  `description_ar.ilike.%${term}%`,
                  `country.ilike.%${term}%`,
                  `language.ilike.%${term}%`,
                ])
                .join(","),
            );
          }

          const { data: rows, error } = await query
            // Featured first: somebody who said only "television" gets the
            // channels Visionex would put in front of them, not an accident.
            .order("is_featured", { ascending: false })
            .order("sort_order", { ascending: true })
            .limit(25);
          if (error) throw error;

          // Belt and braces over the view. A row carrying a stream column means
          // the query has been pointed at the table, and the honest answer then
          // is no channels rather than a leak.
          const safe = Array.isArray(rows) ? rows.filter((row) => !carriesStream(row)) : rows;
          const channels = readChannels(safe);
          log("tv", { outcome: channels.length > 0 ? "listed" : "empty", count: channels.length });
          await reply(
            formatChannels({ language: answerLanguage, channels }),
            channels.length > 0 ? "reply" : "unsupported",
          );
          continue;
        } catch (e) {
          console.error("[whatsapp] tv lookup failed:", describeError(e));
          log("tv", { outcome: "unavailable" });
          await reply(tvUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }
      }

      const radioRequest = aiFocused || !featureOn("services.radio")
        ? null
        : parseRadioRequest(questionText);
      if (radioRequest?.confident && !humanOwnsThis) {
        try {
          // Terms are stripped of everything that is not a letter, a digit or
          // a space by `stationTerms`, which is what makes interpolating them
          // into a PostgREST filter safe.
          let query = db
            .from("radio_stations_public")
            .select("name, name_ar, language, country, bitrate, is_featured");
          if (radioRequest.terms.length > 0) {
            query = query.or(
              radioRequest.terms
                .flatMap((term) => [
                  `name.ilike.%${term}%`,
                  `name_ar.ilike.%${term}%`,
                  `country.ilike.%${term}%`,
                  `language.ilike.%${term}%`,
                ])
                .join(","),
            );
          }

          const { data: rows, error } = await query
            // Featured first: somebody who said only "music" gets the stations
            // Visionex would put in front of them, not an alphabetical accident.
            .order("is_featured", { ascending: false })
            .order("sort_order", { ascending: true })
            .limit(25);
          if (error) throw error;

          const stations = readStations(rows);
          log("radio", { outcome: stations.length > 0 ? "listed" : "empty" });
          await reply(
            formatStations({ language: answerLanguage, stations }),
            stations.length > 0 ? "reply" : "unsupported",
          );
          continue;
        } catch (e) {
          console.error("[whatsapp] radio lookup failed:", describeError(e));
          await reply(radioUnavailableNotice(answerLanguage), "unsupported");
          continue;
        }
      }

      // ── A picture that already exists ────────────────────────────────────
      //
      // "Send me a photo of ...": a freely licensed picture from Wikimedia
      // Commons or Openverse, delivered as the picture itself. Only an explicit
      // find/send request with an image word matches (and any word that means
      // MAKE rules it out), so asking for a picture to be created goes on exactly
      // as before. When the picture cannot be attached, the sender gets the
      // result's own page (with its licence); when nothing matches, the message
      // carries on to whatever handled it before.
      /**
       * "... with the link" / "send me the link to ...": the answer is the address and nothing is attached.
       * True when it answered. A request that did not ask for a link never comes here.
       */
      const answerWithLinks = async (kind: "image" | "audio" | "video" | "document", query: string): Promise<boolean> => {
        const links = await findExternalLinks(
          { kind, query, language: answerLanguage },
          { fetch: (url, init) => fetch(url, init), env: (name) => Deno.env.get(name), translate: translateWithChain },
        );
        log("external_file", { flow: kind, outcome: links.length > 0 ? "link" : "none", count: links.length });
        if (links.length === 0) return false;
        await reply(links.map((l) => `${l.title}\n${l.url}`).join("\n\n"), "reply");
        return true;
      };

      const imageRequest = humanOwnsThis || !featureOn("services.media")
        ? null
        : parseImageRequest(questionText);
      if (imageRequest && imageRequest.wantsLink && (await answerWithLinks("image", imageRequest.query))) continue;
      if (imageRequest && !imageRequest.wantsLink && token && phoneNumberId) {
        const attached = await attachExternalFile(
          { kind: "image", query: imageRequest.query, language: answerLanguage, count: imageRequest.count },
          {
            fetch: (url, init) => fetch(url, init),
            env: (name) => Deno.env.get(name),
            convert: externalConvert(),
            translate: translateWithChain,
            deliver: (asset) => deliverAsset({ phoneNumberId, token, to: incoming.from, asset }),
            sendText: (body) => reply(body, "reply"),
          },
        );
        log("external_file", { flow: "image", outcome: attached.outcome, count: attached.tried, ...(attached.outcome === "none" ? { reason: attached.detail ?? attached.reason } : { provider: attached.provider }) });
        if (attached.outcome === "delivered") continue;
        if (attached.link) {
          await reply(deliveryFallbackText(answerLanguage).replace("{url}", attached.link.url), "reply");
          continue;
        }
      }

      // ── Videos, podcasts and audiobooks ──────────────────────────────────
      //
      // Open, keyless catalogues: Dailymotion and the Internet Archive for
      // video, iTunes for podcasts, LibriVox and iTunes for audiobooks. A video
      // answer always ends with a YouTube search, so it is never empty; a
      // podcast or audiobook nobody lists goes to the assistant instead.
      // Checked before books, because «كتاب صوتي» starts with «كتاب».
      /** A podcast or audiobook no catalogue had; the assistant is told so. */
      let mediaNotFound: { kind: MediaKind; query: string } | null = null;
      const mediaRequest = aiFocused || humanOwnsThis || !featureOn("services.media")
        ? null
        : parseMediaRequest(questionText);
      if (mediaRequest && !mediaRequest.query) {
        await reply(mediaAskNotice(answerLanguage), "reply");
        continue;
      }
      if (mediaRequest?.query) {
        const request = { kind: mediaRequest.kind, query: mediaRequest.query };

        // Asked for the file itself: a licensed one from a connected open source
        // is delivered as an attachment. Podcasts stay links (a publisher's
        // stream is not a licensed copy). When nothing is delivered the list of
        // links below still follows, so the sender never gets less than before.
        if (token && phoneNumberId && request.kind !== "podcast" && !wantsLink(questionText)) {
          const attached = await attachExternalFile(
            { kind: request.kind, query: request.query, language: answerLanguage },
            {
              fetch: (url, init) => fetch(url, init),
              env: (name) => Deno.env.get(name),
              convert: externalConvert(),
              translate: translateWithChain,
              deliver: (asset) => deliverAsset({ phoneNumberId, token, to: incoming.from, asset }),
              sendText: (body) => reply(body, "reply"),
            },
          );
          log("external_file", { flow: request.kind, outcome: attached.outcome, count: attached.tried, ...(attached.outcome === "none" ? { reason: attached.detail ?? attached.reason } : { provider: attached.provider }) });
          if (attached.outcome === "delivered") continue;
        }

        const found = await searchMedia(request);
        if (found.items.length > 0 || request.kind === "video") {
          log("media", { kind: request.kind, outcome: found.unreachable ? "unreachable" : "listed", count: found.items.length });
          await reply(formatMedia({ language: answerLanguage, request, items: found.items }), "reply");
          continue;
        }
        log("media", { kind: request.kind, outcome: found.unreachable ? "unreachable" : "empty" });
        mediaNotFound = request;
      }

      // ── Books ────────────────────────────────────────────────────────────
      //
      // The Visionex library first, then Open Library — an open catalogue of
      // tens of millions of books that also says which are free to read. A
      // book neither holds still gets an answer: the assistant is told so and
      // says what it knows, rather than the sender being told "not found".
      /** A book no catalogue had; the assistant is told so. */
      let bookNotFound: string | null = null;
      /** A product neither the bazaar nor the catalogue had; likewise. */
      let productNotFound: string | null = null;
      const bookRequest = aiFocused || humanOwnsThis || mediaNotFound || !featureOn("services.books")
        ? null
        : parseBookRequest(questionText);
      if (bookRequest && !bookRequest.query) {
        await reply(bookAskNotice(answerLanguage), "reply");
        continue;
      }
      if (bookRequest?.query) {
        const query = bookRequest.query;
        let library: FoundBook[] = [];
        try {
          // Letters, digits and spaces only, which is what makes interpolating
          // the words into a PostgREST filter safe — the same rule the bazaar
          // search keeps.
          const terms = query
            .replace(/[^\p{L}\p{N}\s]/gu, " ")
            .split(/\s+/u)
            .filter((term) => term.length >= 2)
            .slice(0, 4);
          if (terms.length > 0) {
            const { data: rows, error } = await db
              .from("library_books")
              .select("id, title, published_date, library_authors(name)")
              .eq("publish_status", "published")
              .or(terms.map((term) => `title.ilike.%${term}%`).join(","))
              .limit(25);
            if (error) throw error;
            type BookRow = {
              id: string; title: string; published_date: string | null;
              library_authors: { name: string | null } | { name: string | null }[] | null;
            };
            library = ((rows ?? []) as BookRow[])
              .map((row) => {
                const hits = terms.filter((term) => row.title.toLowerCase().includes(term.toLowerCase())).length;
                const author = Array.isArray(row.library_authors) ? row.library_authors[0] : row.library_authors;
                return { hits, book: libraryBook({ ...row, author: author?.name ?? null }) };
              })
              // Every word of a two-word title, or it is somebody else's book.
              .filter((entry) => entry.hits >= Math.min(terms.length, 2))
              .sort((a, b) => b.hits - a.hits)
              .map((entry) => entry.book);
          }
        } catch (e) {
          console.error("[whatsapp] library lookup failed:", describeError(e));
        }

        // Asked for the file, and the Visionex library does not hold the book:
        // a licensed copy from a connected open source (a Gutenberg text, an
        // OpenStax or Internet Archive PDF) is delivered as an attachment. What
        // cannot be delivered falls through to the list of links below.
        if (library.length === 0 && token && phoneNumberId && !wantsLink(questionText) && (parseFileWish(questionText) || wantsSend(questionText))) {
          const attached = await attachExternalFile(
            { kind: "book", query, language: answerLanguage },
            {
              fetch: (url, init) => fetch(url, init),
              env: (name) => Deno.env.get(name),
              convert: externalConvert(),
              translate: translateWithChain,
              deliver: (asset) => deliverAsset({ phoneNumberId, token, to: incoming.from, asset }),
              sendText: (body) => reply(body, "reply"),
            },
          );
          log("external_file", { flow: "book", outcome: attached.outcome, count: attached.tried, ...(attached.outcome === "none" ? { reason: attached.detail ?? attached.reason } : { provider: attached.provider }) });
          if (attached.outcome === "delivered") continue;
        }

        // Open Library for the catalogue, the Internet Archive for free full texts.
        const [outside, archive] = await Promise.all([searchOpenLibrary(query), searchArchiveTexts(query)]);
        if (library.length > 0 || (outside?.length ?? 0) > 0 || (archive?.length ?? 0) > 0) {
          log("books", { outcome: library.length > 0 ? "library" : "outside", count: library.length + (outside?.length ?? 0) + (archive?.length ?? 0) });
          await reply(
            formatBooks({ language: answerLanguage, query, library, outside: outside ?? [], archive: archive ?? [] }),
            "reply",
          );
          continue;
        }
        log("books", { outcome: outside === null && archive === null ? "unreachable" : "empty" });
        bookNotFound = query;
      }

      // ── A recording, a paper or a document that already exists ─────────────
      //
      // "Find research papers about ... and send them": an open-access PDF with a
      // stated open licence (OpenAlex), or a PDF or recording on Wikimedia Commons or
      // the Internet Archive, delivered as the file. Same rule as a picture: only an
      // explicit find/send request matches, anything that asks to make, summarise,
      // explain or translate is left alone, a file that cannot be attached is
      // answered with the result's own page, and no match carries on as before.
      const assetRequest = humanOwnsThis || bookNotFound || mediaNotFound || !featureOn("services.media")
        ? null
        : parseAssetRequest(questionText);
      if (assetRequest && assetRequest.wantsLink && (await answerWithLinks(assetRequest.kind, assetRequest.query))) continue;
      if (assetRequest && !assetRequest.wantsLink && token && phoneNumberId) {
        const attached = await attachExternalFile(
          { kind: assetRequest.kind, query: assetRequest.query, language: answerLanguage, count: assetRequest.count },
          {
            fetch: (url, init) => fetch(url, init),
            env: (name) => Deno.env.get(name),
            convert: externalConvert(),
            translate: translateWithChain,
            deliver: (asset) => deliverAsset({ phoneNumberId, token, to: incoming.from, asset }),
            sendText: (body) => reply(body, "reply"),
          },
        );
        log("external_file", { flow: assetRequest.kind, outcome: attached.outcome, count: attached.tried, ...(attached.outcome === "none" ? { reason: attached.detail ?? attached.reason } : { provider: attached.provider }) });
        if (attached.outcome === "delivered") continue;
        if (attached.link) {
          await reply(deliveryFallbackText(answerLanguage).replace("{url}", attached.link.url), "reply");
          continue;
        }
      }

      const bazaarRequest = aiFocused || bookNotFound || mediaNotFound || !featureOn("services.bazaar")
        ? null
        : parseBazaarRequest(questionText);
      /**
       * Set when a weak shopping guess found nothing, so the message falls
       * through to the ordinary assistant instead of being answered.
       *
       * The alternative is telling somebody who asked "do you have a number I
       * can call" that no products matched — technically true, and useless.
       */
      let bazaarFellThrough = false;
      if (bazaarRequest && !humanOwnsThis) {
        if (bazaarRequest.intent === "sell") {
          await reply(sellGuidance(answerLanguage), "reply");
          continue;
        }

        try {
          if (bazaarRequest.intent === "browse") {
            const { count } = await db
              .from("bazaar_products")
              .select("id, bazaar_shops!inner(id)", { count: "exact", head: true })
              .eq("bazaar_shops.is_active", true);
            await reply(browseNotice(answerLanguage, count ?? 0), "reply");
            continue;
          }

          // Every term has already been stripped of everything that is not a
          // letter, a digit or a space by `searchTerms`, which is what makes
          // interpolating them into a PostgREST filter safe: a comma, a
          // parenthesis or a quote cannot survive that far.
          const filter = bazaarRequest.terms
            .flatMap((term) => [`name.ilike.%${term}%`, `description.ilike.%${term}%`])
            .join(",");

          const { data: rows, error } = await db
            .from("bazaar_products")
            .select("name, description, price, in_stock, bazaar_shops!inner(name, is_active)")
            .or(filter)
            .eq("bazaar_shops.is_active", true)
            .limit(25);
          if (error) throw error;

          type Row = {
            name: string; description: string | null; price: number; in_stock: boolean | null;
            bazaar_shops: { name: string | null } | { name: string | null }[] | null;
          };

          // OR at the database and ranked here, rather than AND at the
          // database. "زيت زيتون" against a listing called "زيت الزيتون"
          // matches both terms and should lead; a listing matching one term
          // should still appear rather than vanishing into an empty result.
          const scored = ((rows ?? []) as Row[])
            .map((row) => {
              const haystack = `${row.name} ${row.description ?? ""}`.toLowerCase();
              const hits = bazaarRequest.terms.filter((term) => haystack.includes(term)).length;
              const shop = Array.isArray(row.bazaar_shops) ? row.bazaar_shops[0] : row.bazaar_shops;
              const listing: BazaarListing = {
                name: row.name,
                description: row.description,
                price: Number(row.price),
                inStock: row.in_stock !== false,
                shopName: shop?.name ?? null,
              };
              return { listing, hits };
            })
            // In-stock first among equally relevant listings: "we have it" is
            // a better answer than "we had it" when both are true.
            .sort((a, b) => b.hits - a.hits || Number(b.listing.inStock) - Number(a.listing.inStock))
            .slice(0, 5)
            .map((entry) => entry.listing);

          if (scored.length > 0) {
            await reply(
              formatListings({ language: answerLanguage, listings: scored, terms: bazaarRequest.terms }),
              "reply",
            );
          } else if (bazaarRequest.confident) {
            // ── Nothing in the bazaar. Ask the catalogue ──────────────────
            //
            // `bazaar_products` is what shops have listed; `products` is the
            // Visionex catalogue, and the Commerce Agent searches it properly —
            // intent, ranking, de-duplication, condition grouping, pricing. It
            // has taken a `channel` since it was written and nothing ever
            // passed it "whatsapp", so a sender whose thing no shop happened to
            // list was told "nothing found" while the website had an agent.
            //
            // Called in process rather than over HTTP: the handler builds its
            // own service-role client, and a second network hop inside a
            // webhook that Meta is timing buys nothing.
            //
            // Only for a confident shopping request. A weak guess still falls
            // through to the assistant — searching a catalogue because somebody
            // said "do you have a minute" is worse than not searching.
            const offers = await sourceFromCatalogue(bazaarRequest.terms.join(" "));

            if (offers !== null && offers.length > 0) {
              log("sourcing", { outcome: "offered", count: offers.length });
              await reply(formatSourcedOffers({ language: answerLanguage, offers }), "reply");
            } else {
              // Not stocked, or the agent could not be reached. Either way a bare
              // "not found" is a dead end, so the assistant answers instead: what
              // the item is and what it usually costs, marked as an estimate, and
              // that the Visionex team can source it.
              log("sourcing", { outcome: offers === null ? "unreachable" : "empty" });
              productNotFound = bazaarRequest.terms.join(" ");
              // The big stores first — a real place to look right now — then
              // the assistant's explanation of the item.
              await reply(storeSearchLinks(productNotFound, answerLanguage), "reply");
              bazaarFellThrough = true;
            }
          } else {
            console.log("[whatsapp] weak bazaar guess found nothing — handing back to the assistant");
            bazaarFellThrough = true;
          }
        } catch (e) {
          console.error("[whatsapp] bazaar lookup failed:", describeError(e));
          // A database fault is worth saying out loud to somebody who clearly
          // meant the shop, and worth swallowing for somebody who probably did
          // not — they get the assistant, which is what they wanted anyway.
          if (bazaarRequest.confident) {
            await reply(bazaarUnavailableNotice(answerLanguage), "unsupported");
          } else {
            bazaarFellThrough = true;
          }
        }
        if (!bazaarFellThrough) continue;
      }

      // ── Sources about a subject ──────────────────────────────────────────
      //
      // "Sources about ...": links from the open sources of the subject's topic.
      // When none answers, the message carries on to the assistant.
      const sourcesRequest = aiFocused || humanOwnsThis || !featureOn("services.media")
        ? null
        : parseSourcesRequest(questionText);
      if (sourcesRequest) {
        const links = await findSourceLinks(
          { query: sourcesRequest.query, language: answerLanguage },
          { fetch: (url, init) => fetch(url, init), env: (name) => Deno.env.get(name), translate: translateWithChain },
        );
        log("external_sources", { outcome: links.length > 0 ? "link" : "none", count: links.length });
        if (links.length > 0) {
          await reply(formatSourceLinks(links), "reply");
          continue;
        }
      }

      // ── Answered locally, before any provider ───────────────────────────
      //
      // "thanks", "bye", "what can you do", "open the library": fixed public
      // text, the same for every sender, that no model needs to write. Only for
      // plain text (a voice note keeps its spoken reply path) and only for a
      // sender the plan allows to ask at all, so a match changes what is
      // answered and never who may be answered. Anything not recognised
      // outright falls through to exactly what ran before.
      if (!spokenInput && !incoming.media) {
        const local = answerLocally(questionText, {
          preferredLocale: answerLanguage,
          format: "plain",
          baseUrl: "https://visionex.app",
        });
        if (local && (await entitlement()).allowed) {
          const metric = localIntentMetric("whatsapp", local, 0);
          log("local_intent", {
            reason: metric.intent,
            language: metric.locale,
            outcome: metric.method,
            ms: Math.round(metric.ms),
            status: Math.round(metric.confidence * 100),
          });
          await reply(local.reply, "reply");
          continue;
        }
      }

      // ── A spoken greeting or farewell, answered by its own recording ─────
      //
      // Off unless WHATSAPP_LOCAL_ACK and WHATSAPP_LOCAL_AUDIO are both "1", and
      // only for a voice note whose whole transcript is one pleasantry whose clip a
      // person has approved. Placed after every flow, gate and the entitlement
      // check above, so it changes what an allowed sender hears and nothing else.
      // Anything else falls through to exactly what ran before. See localAck.ts.
      if (spokenInput && incoming.media && !incoming.media.caption) {
        const ack = ackFor(questionText, (name) => Deno.env.get(name));
        if (ack && (await entitlement()).allowed) {
          log("local_ack", { reason: ack.id, language: ack.language, outcome: "audio" });
          phraseContext = "voice_pleasantry";
          await reply(ack.reply, "reply");
          continue;
        }
      }

      // ── Triage ────────────────────────────────────────────────────────
      //
      // A label, not an answer: it never blocks the reply, and an unclassified
      // message is a normal state. The obvious cases skip the model entirely.
      const askedForHuman = userAskedForHuman(questionText);
      let category: Category | null = quickCategory({
        text: questionText,
        askedForHuman,
        hasMedia: !!incoming.media,
      });
      // ── Ask locally before paying anybody to read it ────────────────────
      //
      // A category is a routing label: never shown to the customer, never part
      // of an answer, and an unclassified message is already a state this
      // function handles. So it is the safest thing to answer without a model,
      // and until now every message `quickCategory` could not settle cost a
      // provider round trip to produce a word nobody reads.
      //
      // `localCategory` returns a label only when it is confident, and holds
      // `complaint` — one of the two labels that escalate to a person — to a
      // higher bar than the rest. Everything below the floor falls through to
      // exactly the call that was being made before, so this can save a call
      // but cannot cost an answer.
      if (!category) {
        const local = localCategory({ text: questionText });
        if (local.category) category = local.category;
        log("classified", {
          reason: local.category ? "local" : "deferred",
          category: local.category ?? undefined,
          // A count and a rounded score. Never the message.
          count: local.matched,
          status: Math.round(local.confidence * 100),
        });
      }

      // What the phrase base knows about these words: a label without a model
      // call, and a hint for the one that answers.
      const phraseMatches = await matchPhrases(() =>
        db.rpc("match_bot_phrase", { p_locale: answerLanguage, p_text: questionText }));
      category ??= phraseCategory(phraseMatches);

      if (!category) {
        // A label, on a clock. Classification does not gate the reply — an
        // unclassified message is a normal state — so a provider that hangs
        // must cost the label and nothing else. `withDeadline` returns null
        // for both a timeout and a failure, because the answer to each is the
        // same: carry on without it.
        const classified = await withDeadline(
          () => structuredCompletionWithFallback({
            targets: CLASSIFY_TARGETS,
            system: CLASSIFY_INSTRUCTION,
            userText: questionText.slice(0, 1_000),
            schema: CLASSIFY_SCHEMA as unknown as Record<string, unknown>,
            toolName: "classify_message",
            maxTokens: 24,
          }),
          CLASSIFY_TIMEOUT_MS,
          (error, timedOut) => log.fail("classify_failed", error, { reason: timedOut ? "timeout" : "error" }),
        );
        const label = (classified?.result as { category?: unknown } | null)?.category;
        if (isCategory(label)) category = label;
      }
      if (category) {
        await db.from("whatsapp_messages").update({ category }).eq("wa_message_id", incoming.messageId);
        await db.from("whatsapp_conversations").update({ last_category: category }).eq("id", conversationId);
      }
      console.log(`[whatsapp] category=${category ?? "none"}`);

      /** Escalate, and leave a briefing so the customer need not repeat themselves. */
      const escalate = async (reason: EscalationReason) => {
        let briefing: string | null = null;
        try {
          const { data: recent } = await db
            .from("whatsapp_messages")
            .select("direction, body, kind")
            .eq("conversation_id", conversationId)
            .order("created_at", { ascending: false })
            .limit(20);
          const material = (recent ?? [])
            .reverse()
            .map((row) => `${row.direction === "inbound" ? "Customer" : "Assistant"}: ${row.body}`)
            .join("\n")
            .slice(0, 8_000);
          if (material) {
            // Bounded, because staff never see a blank briefing field anyway:
            // `fallbackBriefing` fills it below. Waiting indefinitely for a
            // nicer summary of a conversation that has already been escalated
            // is the least valuable thing this function could be doing.
            const drafted = await withDeadline(
              async () => {
                const { result: stream } = await streamChatCompletionWithFallback({
                  targets: SUMMARY_TARGETS,
                  system: HANDOFF_INSTRUCTION,
                  messages: [{ role: "user", content: material }],
                  maxTokens: 240,
                });
                return redactSummary(await collectStream(stream));
              },
              BRIEFING_TIMEOUT_MS,
              (error, timedOut) => log.fail("briefing_failed", error, { reason: timedOut ? "timeout" : "error" }),
            );
            briefing = drafted;
          }
        } catch (e) {
          console.error("[whatsapp] handoff briefing failed:", describeError(e));
        }

        await db
          .from("whatsapp_conversations")
          .update({
            escalated: true,
            escalated_at: new Date().toISOString(),
            escalation_reason: reason,
            // Staff never see a blank briefing field.
            handoff_summary: briefing || fallbackBriefing(reason, questionText),
            handoff_summary_at: new Date().toISOString(),
          })
          .eq("id", conversationId);
      };

      // An explicit request for a person is honoured immediately — the model
      // does not get to talk the user out of it.
      if (askedForHuman) {
        await escalate("user_request");
        await reply(handoverNotice(answerLanguage), "handover");
        continue;
      }

      // Once a human owns the conversation, the bot stops answering so the
      // user is not talking to both at once. `control` is the explicit
      // owner-set state; `escalated` is the automatic one. Either silences
      // the assistant, and only the owner can hand control back.
      //
      // With one exception, which `assistantIsSilenced` owns: an escalation
      // that says the *provider* was unreachable is an outage, not a handover,
      // and half an hour later there is nothing for a person to own and a
      // sender who has been ignored ever since.
      //
      // Inside that half hour the cooldown still holds — there is no sense
      // calling a provider that just failed — but it is spent saying so. Going
      // silent here is what made an outage indistinguishable from being
      // ignored, which is the one thing a sender cannot tell apart and the one
      // thing they should never have to.
      const askedAt = Date.now();
      if (assistantIsSilenced(existing as Record<string, unknown> | null, Date.now())) {
        if (!personOwnsConversation(existing as Record<string, unknown> | null, askedAt)) {
          log("ai_cooldown", { reason: String(existing?.escalation_reason ?? "unknown") });
          await reply(failureNotice(answerLanguage), "handover");
        }
        continue;
      }

      // The outage is over, so the flag that recorded it goes. Left standing it
      // would keep this thread in the escalated queue for ever and re-silence
      // nothing — but a row that says a conversation needs a person, when it
      // does not, is the queue lying to whoever reads it. The handover message
      // the sender already received stays in the transcript.
      //
      // Only an outage's flag. A handover whose hold is over still needs a
      // person to read it; the assistant answering again does not change that,
      // so the thread stays in the queue with its briefing.
      if (existing?.escalated === true && isTechnicalEscalation(existing?.escalation_reason)) {
        await db
          .from("whatsapp_conversations")
          .update({ escalated: false, escalation_reason: null })
          .eq("id", conversationId);
        log("escalation_cleared", {
          reason: String((existing as Record<string, unknown> | null)?.escalation_reason ?? "unknown"),
        });
      }

      // ── The assistant's own input rules ───────────────────────────────
      //
      // Checked here rather than at the top of the webhook because this is the
      // only path that spends money on the message: a question too long to
      // answer is a question worth refusing before a provider reads it, and an
      // empty one is worth refusing before a model is asked to answer nothing.
      const limits = assistantLimits();
      const checked = checkQuestion(questionText, limits);
      if (!checked.ok) {
        await reply(
          assistantSays(checked.problem === "empty" ? "emptyQuestion" : "tooLong", answerLanguage),
          "unsupported",
        );
        log("ai_input_rejected", { problem: checked.problem, chars: questionText.length });
        await saveSession();
        continue;
      }
      questionText = checked.question;

      // ── Ask the existing assistant ────────────────────────────────────
      //
      // Scoped to the current thread. "New conversation" moves
      // `ai_thread_started_at` forward and nothing before it is replayed —
      // which is the whole of what that button does, since none of it is
      // deleted.
      // Never further back than 24 hours either: a conversation stays one
      // conversation for a day, and a thread older than that starts clean.
      const threadStartedAt = continuityStart((existing?.ai_thread_started_at as string | null) ?? null, Date.now());
      const threadFilter = <T extends { gte: (column: string, value: string) => T }>(query: T): T =>
        threadStartedAt ? query.gte("created_at", threadStartedAt) : query;

      const { data: history } = await threadFilter(
        db
          .from("whatsapp_messages")
          .select("direction, body, kind")
          .eq("conversation_id", conversationId),
      )
        .order("created_at", { ascending: false })
        .limit(HISTORY_LIMIT);


      const replayRows = (history ?? []).filter(isReplayable).reverse();
      const turns = budgetTurns(
        replayRows
          .map((row) => ({
            role: row.direction === "inbound" ? ("user" as const) : ("assistant" as const),
            content: row.body as string,
          })),
      );

      // ── Rolling summary ───────────────────────────────────────────────
      //
      // Older turns are condensed once and replayed as background, so a long
      // conversation stays coherent without every message carrying its whole
      // history. Refreshed on a message count, not on every turn.
      const { count: inboundCount } = await threadFilter(
        db
          .from("whatsapp_messages")
          .select("id", { count: "exact", head: true })
          .eq("conversation_id", conversationId)
          .eq("direction", "inbound"),
      );

      // A summary older than the window is dropped, not replayed: it is the
      // one place yesterday's conversation could otherwise leak into today's.
      let summary = summaryIsFresh(existing?.summary_updated_at as string | null, Date.now())
        ? ((existing?.summary as string | null) ?? null)
        : null;
      if (needsSummary({
        inboundCount: inboundCount ?? 0,
        summarizedCount: (existing?.summarized_message_count as number) ?? 0,
        hasSummary: !!summary,
      })) {
        try {
          const { data: older } = await threadFilter(
            db
              .from("whatsapp_messages")
              .select("direction, body, kind")
              .eq("conversation_id", conversationId),
          )
            .order("created_at", { ascending: false })
            .range(HISTORY_LIMIT, HISTORY_LIMIT + 60);

          const material = (older ?? [])
            .filter(isReplayable)
            .reverse()
            .map((row) => `${row.direction === "inbound" ? "Customer" : "Assistant"}: ${row.body}`)
            .join("\n")
            .slice(0, 12_000);

          if (material) {
            // A summary is an optimisation. Losing it costs context, not the
            // reply — so it gets a clock, and a provider that hangs here does
            // not hold up the answer the customer is actually waiting for.
            const drafted = await withDeadline(
              async () => {
                const { result: stream } = await streamChatCompletionWithFallback({
                  targets: SUMMARY_TARGETS,
                  system: SUMMARY_INSTRUCTION,
                  messages: [{ role: "user", content: material }],
                  maxTokens: 260,
                });
                return redactSummary(await collectStream(stream));
              },
              SUMMARY_TIMEOUT_MS,
              (error, timedOut) => log.fail("summary_failed", error, { reason: timedOut ? "timeout" : "error" }),
            );
            if (drafted) {
              summary = drafted;
              await db.from("whatsapp_conversations").update({
                summary: drafted,
                summary_updated_at: new Date().toISOString(),
                summarized_message_count: inboundCount ?? 0,
              }).eq("id", conversationId);
            }
          }
        } catch (e) {
          // A summary is an optimisation. Losing it costs context, not the reply.
          console.error("[whatsapp] summary refresh failed:", describeError(e));
        }
      }

      // ── "Did you mean…?" ──────────────────────────────────────────────
      //
      // Everything that matches words has declined by here. A short message that
      // is clearly *about* one of our features, in words we never stored, gets
      // asked about it instead of a general answer. It never opens anything: the
      // reply tells the sender what to type, and that goes through the router.
      // `INTENT_SUGGEST=off` switches it off with no deploy; the log carries a
      // score and a reason, never the message.
      if (
        !aiFocused && !humanOwnsThis && incoming.text && looksLikeARequest(questionText) &&
        (Deno.env.get("INTENT_SUGGEST") ?? "").trim().toLowerCase() !== "off"
      ) {
        try {
          const found = await guessIntent({
            db,
            embed: (texts) => createEmbedding(texts),
            text: questionText,
            language: answerLanguage,
            isOn: (nodeId) => featureOn(nodeId),
          });
          log("intent", {
            outcome: found.guess ? "suggested" : "none",
            reason: found.reason,
            node: found.guess?.nodeId ?? null,
            top: Math.round(found.top * 1000) / 1000,
            margin: Math.round(found.margin * 1000) / 1000,
          });
          if (found.guess) {
            await reply(
              say("intentSuggest", answerLanguage)
                .replace("{title}", found.guess.title)
                .replace("{alias}", found.guess.alias),
              "reply",
            );
            continue;
          }
        } catch (e) {
          // Embeddings are a convenience: a provider that is down costs the
          // suggestion, never the answer.
          console.error("[whatsapp] intent suggestion failed:", describeError(e));
        }
      }

      const assistant = getAssistant("whatsapp-support");
      if (!assistant) throw new Error("whatsapp-support assistant is not registered");

      const answerIn = answerLanguage;

      // ── Grounding ─────────────────────────────────────────────────────
      //
      // Without retrieved material the model answers Visionex questions from
      // its priors, and a confident invented refund policy is worse than "I
      // don't know" because the customer acts on it. A weak match is worse
      // still: it reads as authoritative while being about something else, so
      // anything below the similarity floor is discarded and the model is told
      // it has no source.
      // Every bound lives in `whatsappKnowledge.ts` — query length, candidate
      // rows, passages kept, characters per passage and in total, the trusted
      // source list, and a wall-clock deadline over the whole thing. Nothing
      // throws out of it: a slow embedding provider or a database that will not
      // answer costs the grounding and never the reply, and the no-passage
      // directive is the *safe* state rather than the degraded one.
      const grounding = await retrieveKnowledge(
        // A short follow-up is searched together with the question before it.
        contextualQuery(questionText, turns.filter((turn) => turn.role === "user").map((turn) => turn.content)),
        {
        embed: async (text) => (await createEmbedding([text]))[0] ?? [],
        match: async (vector, limit) => {
          const { data, error } = await db.rpc("match_embeddings", {
            query_embedding: vector,
            match_count: limit,
          });
          if (error) throw error;
          return (data ?? []) as MatchRow[];
        },
        },
      );
      const passages = grounding.passages;
      log("grounding", {
        status: grounding.status,
        passages: passages.length,
        candidates: grounding.candidates,
        ms: grounding.ms,
        ...(grounding.status === "degraded" ? { reason: grounding.reason } : {}),
      });

      // One notice, before the call and never inside a retry: two "working on
      // it" messages read as stuck rather than busy. Filed as canned text so it
      // never returns to the model as a turn, and never spoken — a notification
      // sound saying "hold on" is not worth a voice note.
      // The council, for a hard question. The owner's number only until it has
      // been tried; it takes longer, so it is announced like any long ask.
      const council = isOwner(incoming.from, configuredOwner) && isHardQuestion(questionText);
      if (council || shouldAnnounceWork(questionText, limits, spokenInput)) {
        await reply(assistantSays("working", answerLanguage), "unsupported");
      }

      session = { ...session, step: AI_PROCESSING };
      await saveSession();

      /**
       * The little the model is told about who it is talking to.
       *
       * A first name, a language and a country — the three facts that change an
       * answer. Not the email, not the date of birth, not the gender, and not
       * the phone number: none of them make an answer better, and all of them
       * would then be sitting in a provider's request log. `userContext` is the
       * only door out of the profile, so this is narrow by construction rather
       * than by somebody remembering to redact.
       *
       * Null when there is nothing worth saying, which is what a sender with no
       * profile gets — rather than a sentence full of "unknown" that a model
       * will cheerfully read back to them.
       */
      const persona = personalizationDirective(
        userContext(readProfile(incoming.from, existing as Record<string, unknown> | null), answerIn),
      );

      // The last gate, and the one most senders meet: everything cheap has
      // already answered and returned by here, so what is left is a model
      // call. Checked immediately before it, not earlier — a question the
      // menu, the weather or the bazaar could answer never costs anybody a
      // request from their allowance.
      if (!(await maySpend())) continue;

      // The ask itself is one call with the provider handed to it. Production
      // passes the registry's chain; the suite passes a function that returns
      // what the case needs. Nothing here knows which it has, and no
      // environment variable decides — that is what makes the failure, timeout
      // and empty-answer paths testable rather than merely written down.
      // "…as a Word file": the one answer is written as a document and sent
      // as a .docx. Not for a spoken question — that answer is a voice note.
      const wantsDocument = !spokenInput && wantsWordDocument(questionText);
      const withCouncil = (single: AskProvider): AskProvider =>
        council
          ? councilProvider({
              members: councilMembers(),
              judge: single,
              fallback: single,
              note: (count, ms) => log("council", { count, ms }),
            })
          : single;

      // "Sentences with the word X": real ones, from the files on the server.
      const wanted = exampleRequest(questionText, answerIn);
      const examples = wanted ? await examplesViaProcessor({ ...wanted, to: translationLanguage(wanted, answerIn) }) : [];

      const asked = await askAssistant(
        {
          systemParts: [
            assistant.systemPrompt,
            languageDirective(answerIn),
            persona,
            // Last day of this thread: the list just offered, short
            // follow-ups, and the sender's own language and dialect.
            continuityDirective({ question: questionText, rows: replayRows }),
            // The catalog, not the retrieved prose, is what this channel can
            // do — filtered by exactly the flags and capabilities that decide
            // whether a tap would work, so the list the model is given and the
            // menu the sender is shown cannot disagree.
            catalogDirective(availableFeatures(answerIn, disabled, availableCapabilities())),
            // Weather, OCR, location, the bazaar and the handover read live
            // data at the moment they are asked. A passage embedded last month
            // does not, and a model handed both will prefer the prose.
            HANDLER_AUTHORITY_DIRECTIVE,
            knowledgeDirective(passages),
            phraseDirective(phraseMatches),
            examplesDirective(wanted, examples),
            verbosityDirective(existing?.verbosity as string | null),
            // A spoken question gets one voice note, so the answer is written to fit it.
            spokenInput ? SPOKEN_ANSWER_DIRECTIVE : null,
            // What a search just failed to find, so the answer is about the
            // thing asked for rather than an apology for an empty list.
            bookNotFound ? bookNotFoundDirective(bookNotFound) : null,
            mediaNotFound ? mediaNotFoundDirective(mediaNotFound) : null,
            productNotFound ? productNotFoundDirective(productNotFound) : null,
            wantsDocument ? WORD_DOCUMENT_DIRECTIVE : null,
            // Pictures, recordings, videos and papers ARE sendable here; the model is told so.
            ASSET_CAPABILITY_DIRECTIVE,
            // The same for speech: any answer can be read aloud on request.
            READ_ALOUD_CAPABILITY_DIRECTIVE,
          ],
          summary,
          turns,
          question: questionText,
          ...(council ? { timeoutMs: COUNCIL_ASK_TIMEOUT_MS } : {}),
        },
        withCouncil(withLocalChat(chainProvider(), {
          log,
          language: answerIn,
          // The site's own published articles, in the sender's language, for the
          // local model's lookups. Same query and same exclusions as the news list.
          visionexNews: async () => {
            const { data } = await db
              .from("news_articles")
              .select("id, title, description, category, published_at, translations")
              .eq("published", true)
              .neq("category", NEWS_EXCLUDED_CATEGORY)
              .order("published_at", { ascending: false, nullsFirst: false })
              .limit(NEWS_LIST_SIZE);
            return readArticles(data).map((article) => ({ ...articleText(article, answerIn), date: article.publishedAt }));
          },
        })),
      );

      // Out of AI_PROCESSING on every path out of the ask: a state a sender can
      // enter and not leave is worse than no state at all.
      session = {
        ...session,
        step: assistantOwnsInput(session.feature) ? AI_CONVERSATION : null,
        pending: null,
      };

      if (asked.status !== "answered") {
        if (asked.status === "failed") {
          // A reason and a status number. Never a message, never a stack: a
          // provider's error body can quote the prompt back, and the prompt
          // contains the customer's message.
          console.error(`[whatsapp] provider ${asked.reason}:`, asked.httpStatus || "unknown");
          log("ai_failed", { reason: asked.reason, status: asked.httpStatus, ms: asked.ms });
          await escalate("ai_unavailable");
        } else {
          // Answered with nothing. WhatsApp rejects an empty message, and a
          // blank bubble is a worse answer than an apology.
          log("ai_empty", { provider: asked.provider, ms: asked.ms });
        }
        await reply(failureNotice(answerLanguage), "handover");
        await saveSession();
        continue;
      }

      log("ai_answered", {
        provider: asked.provider,
        model: asked.model,
        ms: asked.ms,
        chars: asked.text.length,
      });
      const answer = asked.text;

      // Counted here, where an answer exists. A failed or empty call returned
      // above and cost the sender nothing, which is the only fair way round:
      // the provider bill is ours, not theirs.
      await spent("ai");

      // Split rather than truncated. A cut-off answer is worse than a long one,
      // and the parts are sent in order, each ending somewhere a reader can
      // stop. The ceiling is configurable and bounded; nothing past the last
      // part is sent, because the prompt asks for brevity in the first place.
      // A typed answer is split to WhatsApp's text ceiling. A spoken one is
      // not: that ceiling is about text, `speechSegments` does the bounding for
      // audio, and three text parts each becoming three voice notes would be
      // nine voice notes for one question. The answer itself was generated
      // exactly once either way — this only chooses how it travels.
      // Asked for as a Word file: the same answer, as a .docx. Anything short
      // of Meta accepting the file sends the text instead — the answer was paid
      // for and written, and a transport failure must not lose it.
      let sentAsDocument = false;
      if (wantsDocument && token && phoneNumberId) {
        const document = documentFromAnswer(answer, answerLanguage, localized(nodeById("ocr.word")!.title, answerLanguage));
        const delivered = await deliverAsset({
          phoneNumberId,
          token,
          to: incoming.from,
          asset: {
            bytes: await buildDocx(document),
            mimeType: DOCX_MIME,
            fileName: documentFileName(document.title),
            caption: deliveryCaption(DOCX_MIME, answerLanguage),
          },
        });
        log("asset_delivery", { flow: "document", ...deliveryLogFields(delivered, "bytes", DOCX_MIME) });
        sentAsDocument = delivered.outcome.startsWith("delivered_");
      }

      if (!sentAsDocument) {
        const parts = spokenInput ? [answer] : splitAnswer(answer, limits);
        for (const part of parts) await reply(part, "reply");
        if (parts.length > 1) log("ai_split", { parts: parts.length });
      }
      await saveSession();

      // One warning, after the answer and near the end of the allowance, so
      // running out tomorrow is not a surprise today. `shouldWarn` fires on a
      // single exact value, which is what keeps it from becoming a footer on
      // every message.
      const allowanceNow = await entitlement();
      if (shouldWarn(allowanceNow)) {
        await reply(planWarningNotice(answerLanguage, allowanceNow), "reply");
      }

      // The model was told to say it is handing over when it cannot help.
      // Flag the conversation so the team sees it in the queue.
      if (replySignalsHandover(answer)) {
        await escalate("assistant_handover");
        continue;
      }

      // ── Escalating without being asked ────────────────────────────────
      //
      // A complaint, a payment or access problem, or an assistant that has
      // failed several turns running. Deliberately conservative: escalating a
      // routine question wastes a person's time, but missing a complaint costs
      // a customer. Checked after the reply, so the customer is answered first.
      const { data: recentOutbound } = await db
        .from("whatsapp_messages")
        .select("kind")
        .eq("conversation_id", conversationId)
        .eq("direction", "outbound")
        .order("created_at", { ascending: false })
        .limit(3);
      const consecutiveDeclines = (recentOutbound ?? [])
        .findIndex((row) => row.kind === "reply") === -1
        ? (recentOutbound ?? []).length
        : 0;

      const reason = shouldEscalate({ category, consecutiveDeclines, text: questionText });
      if (reason) {
        console.log(`[whatsapp] escalating unprompted: ${reason}`);
        await escalate(reason);
      }
    } catch (e) {
      // One bad message must not drop the rest of the batch — and a message
      // that failed is deliberately left claimed but unfinished, so Meta's
      // redelivery rescues it instead of discarding it as a duplicate.
      handlingFailed = true;
      const problem = describeError(e);
      console.error("[whatsapp] failed to handle a message:", problem);

      // Structured, so the next one is a row in `whatsapp-diagnose` instead of
      // a console line that workflow is right to withhold. Three allowlisted
      // fields: where the delivery had got to, the normalised code, and whether
      // it was an attachment — which is the difference between "the assistant
      // is down" and "voice notes are".
      report?.("handling_failed", {
        state: stage,
        problem,
        kind: incoming.media?.kind ?? (incoming.location ? "location" : "text"),
      });

      // And the sender is told something.
      //
      // This is the point of the whole block. A person who asks a question and
      // receives nothing has no way to tell a broken assistant from one that is
      // thinking, and for somebody who cannot see the screen there is not even
      // a spinner to misread — they wait, and then they wait longer. One
      // sentence, in their own language, is the difference between a failure
      // and an outage.
      //
      // Best effort, and it can fail in turn: if the send itself is what threw,
      // this throws too, and a failure to apologise must not become a failure
      // of the batch. `answerFailure` refuses to speak when something has
      // already gone out, so an error *after* a successful answer stays silent
      // rather than contradicting it.
      try {
        await answerFailure?.();
      } catch (sendFailed) {
        console.error("[whatsapp] could not send the failure notice:", describeError(sendFailed));
      }
    } finally {
      // Reached by every ordinary way out of the block above, `continue`
      // included — which is what makes this the one place the claim is closed,
      // rather than a line that has to be repeated at each of the thirty-odd
      // exits and will eventually be forgotten at one of them.
      //
      // Its own try/catch: a failure to record that the work finished must not
      // become a failure of the batch. The cost of losing this write is one
      // redelivery re-answering the message after the recovery window, which is
      // the safe direction.
      if (claimedMessageId && !handlingFailed) {
        try {
          await db
            .from("whatsapp_messages")
            .update({ processing_state: "done" })
            .eq("wa_message_id", claimedMessageId);
        } catch (e) {
          console.error("[whatsapp] could not close the processing claim:", describeError(e));
        }
      }
    }
  }

  return new Response("OK", { status: 200 });
});

// ── The media queue ────────────────────────────────────────────────────────
// Below the handler on purpose: it is run by a delivery and by the queue's
// bell, which has no delivery.

/** How soon a long montage is asked after again. Under the bell's minute. */
const MONTAGE_LOOK_AGAIN_MS = 50_000;

/** What a run of the queue is given. */
interface QueueRun {
  db: ReturnType<typeof service>;
  correlationId: string;
  log: ReturnType<typeof createTelemetry>;
  /** The delivery that set this off, when one did: its sender is answered through it. */
  here: { conversationId: string; from: string; reply: (body: string, kind: string) => Promise<void> } | null;
}

/**
 * Claim one queued conversion and run it to the end.
 *
 * Called from `EdgeRuntime.waitUntil` after the delivery has answered, so
 * the ninety seconds happen where no redelivery is waiting on them. The
 * queue's bell calls it too, with no delivery at all (`here` is null).
 *
 * It claims *the oldest* job rather than the one this delivery created,
 * and that is deliberate: it makes every inbound message a drain. A job
 * whose worker was torn down mid-run has its lease expire and is picked
 * up by whoever writes next, or by the bell: a job that ends rings it, and
 * the processing service rings it on a timer, so no scheduler in the
 * database and no credential in it is needed.
 *
 * A job the service was too busy for goes back in line without spending an
 * attempt (`whatsappMediaJobs.ts`).
 *
 * Everything it needs is bound here, once, because the ports are what
 * `runMediaJob` is tested against and a second set built inline would be
 * a second thing that can drift.
 */
async function runQueuedMediaJob(run: QueueRun): Promise<void> {
  const { db, correlationId, log, here } = run;
  const token = Deno.env.get("WHATSAPP_TOKEN");
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  // Set once a job has reached its end: there may be another behind it.
  let settled = false;
  try {
    const { data: claimed, error } = await db
      .rpc("whatsapp_claim_media_job", { _lease_seconds: LEASE_SECONDS, _max_attempts: MAX_ATTEMPTS });
    if (error) {
      console.error("[whatsapp] could not claim a media job:", describeError(error));
      return;
    }
    const job = Array.isArray(claimed) ? claimed[0] : claimed;
    if (!job) return;

    const jobLanguage = (job.language ?? "en") as Language;
    const waitedMs = Date.now() - Date.parse(job.created_at);
    const finishJob = async (status: JobStatus, errorCode: string | null) => {
      if (status === "queued" && waitsForTurn(errorCode, waitedMs)) {
        await db.rpc("whatsapp_requeue_busy_media_job", { _id: job.id });
        return;
      }
      settled = status !== "queued";
      await db.rpc("whatsapp_finish_media_job", { _id: job.id, _status: status, _error_code: errorCode });
    };

    // The claim takes the oldest job of anybody, and this delivery may
    // belong to somebody else: the file and every notice go to the job's
    // own conversation, never to whoever's message happened to drain it.
    const asker = here && job.conversation_id === here.conversationId ? here : null;
    let jobTo = asker?.from ?? "";
    if (!asker) {
      const { data: owner } = await db
        .from("whatsapp_conversations")
        .select("wa_phone")
        .eq("id", job.conversation_id)
        .maybeSingle();
      if (!owner?.wa_phone) {
        await finishJob("failed", "no_recipient");
        return;
      }
      jobTo = owner.wa_phone as string;
    }
    const tellOwner = async (text: string, kind: "reply" | "unsupported") => {
      if (asker) {
        await asker.reply(text, kind);
      } else if (token && phoneNumberId) {
        await sendWhatsAppText({ phoneNumberId, token, to: jobTo, body: text });
      }
    };

    // Left `running` with a short lease: the claim then takes no other
    // montage, and comes back to this one when the lease runs out.
    const holdRender = async (renderId: string) => {
      await db.from("whatsapp_media_jobs")
        .update({
          options: { ...(job.options ?? {}), processor_job: renderId },
          attempts: Math.max(job.attempts - 1, 0),
          lease_until: new Date(Date.now() + MONTAGE_LOOK_AGAIN_MS).toISOString(),
        })
        .eq("id", job.id)
        .eq("status", "running");
      // The rest of the line is not made to wait for a long render.
      settled = true;
    };

    // Queued as a montage, since one studio makes both; told apart by its options.
    if (job.operation === "montage" && job.options?.audiobook === true) {
      const options = job.options as Record<string, unknown>;
      const optional = (value: unknown) => (typeof value === "string" ? value : "");
      const made = await runAudiobookJob(
        {
          id: job.id,
          target: "mp3",
          source_media_id: job.source_media_id,
          options,
          attempts: job.attempts,
          waitedMs,
        },
        {
          read: async () => {
            let bytes: Uint8Array | undefined;
            if (!optional(options.text)) {
              const media = token
                ? await downloadMedia({ mediaId: job.source_media_id, kind: "document", token, trace: correlationId })
                : null;
              // Kept apart from a bad file: an expired or failed download is retried.
              if (!media?.ok) throw new Error("download_failed");
              bytes = media.bytes;
            }
            return await prepareReading({
              text: optional(options.text),
              bytes,
              mimeType: optional(options.mime),
              filename: optional(options.filename),
              readPdf: (input) => extractPdfText(input),
              readOffice: (input, mime) => readOfficeLocally({ bytes: input, mimeType: mime }),
              language: jobLanguage,
              voice: options.voice,
              music: options.music,
              // WhatsApp sends the file when it is ready, so it can wait.
              natural: true,
            });
          },
          render: ({ text, query }) => audiobookLocally({ text, query }),
          collect: (renderId) => collectMontageJob({ jobId: renderId }),
          hold: (renderId) => holdRender(renderId),
          deliver: async (bytes, mimeType, filename): Promise<DeliveryResult> => {
            if (!token || !phoneNumberId) return { outcome: "failed", reason: "whatsapp_transport_error", ms: 0 };
            const delivered = await deliverAsset({
              phoneNumberId,
              token,
              to: jobTo,
              asset: { bytes, mimeType, fileName: filename, caption: deliveryCaption(mimeType, jobLanguage) },
            });
            log("asset_delivery", { flow: "audiobook", ...deliveryLogFields(delivered, "bytes", mimeType) });
            return delivered;
          },
          finish: finishJob,
          notify: async (kind) => {
            if (!token || !phoneNumberId) return;
            const key = kind === "wrong_file" || kind === "unreadable" ? "wrongFile"
              : kind === "too_long" ? "tooLong"
              : kind === "natural_too_long" ? "naturalTooLong"
              : kind === "wrong_language" ? "wrongLanguage"
              : kind === "too_large" ? null
              : kind;
            await sendWhatsAppText({
              phoneNumberId,
              token,
              to: jobTo,
              body: key
                ? audiobookSay(key, jobLanguage)
                  .replace("{limit}", String(key === "naturalTooLong" ? MAX_NATURAL_CHARS : MAX_AUDIOBOOK_CHARS))
                : say("assetTooLarge", jobLanguage),
            });
          },
        },
      );
      log("media_job", { outcome: made, target: "audiobook", attempt: job.attempts });
      return;
    }

    if (job.operation === "montage") {
      const montage = await runMontageJob(
        {
          id: job.id,
          target: job.target,
          source_media_id: job.source_media_id,
          options: job.options ?? {},
          attempts: job.attempts,
          waitedMs,
        },
        {
          download: async (mediaId, kind) => {
            if (!token) return null;
            const media = await downloadMedia({
              mediaId,
              kind,
              // A music file is usually shared as a document, under any of these names.
              extraMimes: kind === "audio" ? MONTAGE_AUDIO_MIMES : undefined,
              token,
              trace: correlationId,
            });
            return media.ok ? media.bytes : null;
          },
          render: (input) => montageLocally(input),
          collect: (jobId) => collectMontageJob({ jobId }),
          hold: async (jobId, first) => {
            await holdRender(jobId);
            if (first && token && phoneNumberId) {
              await sendWhatsAppText({ phoneNumberId, token, to: jobTo, body: montageSay("longRender", jobLanguage) });
            }
          },
          deliver: async (bytes, mimeType, filename): Promise<DeliveryResult> => {
            if (!token || !phoneNumberId) return { outcome: "failed", reason: "whatsapp_transport_error", ms: 0 };
            const delivered = await deliverAsset({
              phoneNumberId,
              token,
              to: jobTo,
              asset: { bytes, mimeType, fileName: filename, caption: deliveryCaption(mimeType, jobLanguage) },
            });
            log("asset_delivery", { flow: "montage", ...deliveryLogFields(delivered, "bytes", mimeType) });
            return delivered;
          },
          finish: async (status, errorCode) => {
            await finishJob(status, errorCode);
            if (status === "failed" && typeof job.options?.trial === "string") {
              await db.rpc("trial_local_release", { _wa_phone: jobTo, _feature: job.options.trial });
            }
          },
          notify: async (kind) => {
            if (!token || !phoneNumberId) return;
            await sendWhatsAppText({
              phoneNumberId,
              token,
              to: jobTo,
              body: kind === "too_long" ? montageSay("tooLong", jobLanguage)
                : kind === "too_large" ? say("assetTooLarge", jobLanguage)
                : kind === "nothing_to_hear" ? montageSay("nothingToHear", jobLanguage)
                : montageSay("failed", jobLanguage),
            });
          },
          report: async (timeline, repeated) => {
            // By the numbers the sender knows their files by, if they re-ordered them.
            const numbers = Array.isArray(job.options?.clipNumbers) ? job.options.clipNumbers as number[] : null;
            const body = montageReport(timeline, repeated, jobLanguage, numbers);
            if (!body || !token || !phoneNumberId) return;
            await sendWhatsAppText({ phoneNumberId, token, to: jobTo, body });
          },
          // Only while the draft is still open: somebody who has moved on
          // is not handed buttons for a flow they left.
          offerAdjustments: async () => {
            if (!token || !phoneNumberId) return;
            if (typeof job.options?.trial === "string") {
              await sendWhatsAppText({
                phoneNumberId, token, to: jobTo,
                body: montageSay("trialDone", jobLanguage).replace("{url}", PRICING_URL),
              });
              return;
            }
            const { data: held } = await db
              .from("whatsapp_conversations")
              .select("pending_operation")
              .eq("id", job.conversation_id)
              .maybeSingle();
            const pending = held?.pending_operation as Parameters<typeof readMontageDraft>[0];
            const open = readMontageDraft(pending, Date.now());
            if (open?.stage !== "done") return;
            // From the job, not the rows: these are the files that were rendered.
            await sendTappable(
              { phoneNumberId, token, to: jobTo, trace: correlationId },
              // The job's files are already in the sender's order: it is not applied twice.
              montagePrompt("done", jobLanguage, undefined, {
                ...open, order: null, items: montageJobItems(job.options),
              }),
            );
          },
        },
      );
      log("media_job", { outcome: montage, target: "montage", attempt: job.attempts });
      return;
    }

    // Two kinds of work, one queue. The claim does not care which, and
    // neither does the lease or the sweep — only the middle differs.
    if (job.operation === "translate") {
      const translated = await runTranslateJob(
        {
          id: job.id,
          target: job.target,
          source_media_id: job.source_media_id,
          source_mime: job.source_mime,
          source_filename: job.source_filename,
          attempts: job.attempts,
          waitedMs,
        },
        {
          download: async (mediaId) => {
            if (!token) return null;
            const media = await downloadMedia({
              mediaId, kind: "document", token, trace: correlationId,
            });
            return media.ok ? media.bytes : null;
          },
          extract: (bytes, mimeType, filename) => extractDocumentText({
            bytes,
            mimeType,
            filename,
            // Both readers are handed in because the module that owns
            // them imports `npm:pdf-parse`, and a module that imports
            // that cannot be loaded by the suite.
            readPdf: (input) => extractPdfText(input),
            readOffice: (input, mime) => readOfficeLocally({ bytes: input, mimeType: mime }),
          }),
          translate: async (text, target) => {
            // `askAssistant` takes the input and the provider as two
            // separate arguments, and its instruction belongs in
            // `systemParts`, not folded into the question text — the
            // same shape the other translation call site in this file
            // already uses via `streamChatCompletionWithFallback`.
            const answer = await askAssistant(
              {
                systemParts: [translateTextPrompt(LANGUAGE_ENDONYM[jobLanguage], target)],
                question: text,
              },
              chainProvider(),
            );
            return answer.status === "answered" ? answer.text : null;
          },
          sendText: async (text) => {
            await tellOwner(text, "reply");
            return true;
          },
          sendFile: async (content, filename, mime) => {
            if (!token || !phoneNumberId) return false;
            const delivered = await deliverAsset({
              phoneNumberId,
              token,
              to: jobTo,
              asset: {
                bytes: new TextEncoder().encode(content),
                mimeType: mime,
                fileName: filename,
                caption: deliveryCaption(mime, jobLanguage),
              },
            });
            log("asset_delivery", { flow: "translate", ...deliveryLogFields(delivered, "bytes", mime) });
            return delivered.outcome.startsWith("delivered_");
          },
          finish: finishJob,
          // Each reason needs a different thing from the sender, which is
          // why they are not one sentence. A scan needs a photograph of
          // the page; an empty file needs a different file; a protected
          // one needs an unprotected copy.
          notify: async (reason) => {
            await tellOwner(
              reason === "scanned_pdf" ? scannedPdfNotice(jobLanguage)
                : reason === "encrypted_pdf" ? encryptedDocumentNotice(jobLanguage)
                : reason === "unsupported_format" ? unsupportedDocumentNotice(jobLanguage)
                : failedNotice(jobLanguage),
              "unsupported",
            );
          },
        },
      );
      log("media_job", { outcome: translated, target: "translate", attempt: job.attempts });
      return;
    }

    const outcome = await runMediaJob(
      {
        id: job.id,
        target: job.target,
        options: job.options ?? {},
        source_media_id: job.source_media_id,
        source_filename: job.source_filename,
        attempts: job.attempts,
        waitedMs,
      },
      {
        download: async (mediaId) => {
          if (!token) return null;
          // A document conversion carries its source format in the options.
          // It used to be downloaded as a "video" like everything else,
          // and that kind's type list refuses a PDF, so every PDF to Word
          // job failed at once and was retried until it gave up.
          const isDocument = typeof job.options?.from === "string";
          const media = await downloadMedia({
            mediaId,
            // Otherwise the ceiling that matters is the conversion
            // service's, and `video` carries the largest of the limits.
            kind: isDocument ? "document" : "video",
            extraMimes: isDocument ? DOC_CONVERT_MIMES : undefined,
            token,
            trace: correlationId,
          });
          return media.ok ? media.bytes : null;
        },
        // A long PDF is a job on the server; this worker is already off the request path, so it waits.
        convert: (bytes, query) => convertMediaLocally({ bytes, query, followJobs: true, timeoutMs: 140_000 }),
        deliver: async (bytes, mimeType, filename): Promise<DeliveryResult> => {
          if (!token || !phoneNumberId) return { outcome: "failed", reason: "whatsapp_transport_error", ms: 0 };
          const delivered = await deliverAsset({
            phoneNumberId,
            token,
            to: jobTo,
            asset: { bytes, mimeType, fileName: filename, caption: deliveryCaption(mimeType, jobLanguage) },
          });
          log("asset_delivery", { flow: "convert", ...deliveryLogFields(delivered, "bytes", mimeType) });
          return delivered;
        },
        finish: finishJob,
        // The sender is told in the language the job was created in, not
        // the language of whatever message happened to drain it — this
        // delivery may belong to somebody else entirely.
        notify: async (kind) => {
          if (!token || !phoneNumberId) return;
          await sendWhatsAppText({
            phoneNumberId,
            token,
            to: jobTo,
            // A file too large for WhatsApp is not a failed conversion:
            // the sender is told what would get it through.
            body: kind === "too_large" ? say("assetTooLarge", jobLanguage) : failedNotice(jobLanguage),
          });
        },
      },
    );
    log("media_job", { outcome, target: job.target, attempt: job.attempts });
  } catch (e) {
    // A drain that throws must not take the delivery with it — this runs
    // after the response has already gone back, so there is nothing left
    // to tell anybody.
    console.error("[whatsapp] media drain failed:", describeError(e));
  } finally {
    if (settled) {
      await ringQueue({ baseUrl: Deno.env.get("SUPABASE_URL"), token: Deno.env.get("MEDIA_PROCESSOR_TOKEN") });
    }
  }
}

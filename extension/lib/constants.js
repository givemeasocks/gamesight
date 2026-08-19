// Shared message-type / storage-key constants used across background, content, sidepanel, options.

export const MSG = {
  // sidepanel -> background
  START_COLLECTION: 'psight:startCollection',
  CANCEL_COLLECTION: 'psight:cancelCollection',
  GET_LAST_RESULT: 'psight:getLastResult',

  // background -> sidepanel (broadcast)
  PROGRESS: 'psight:progress',
  RESULT: 'psight:result',
  ERROR: 'psight:error',

  // background <-> content script
  OPEN_REVIEW_DIALOG: 'psight:openReviewDialog',
  EXTRACT_LOADED_REVIEWS: 'psight:extractLoadedReviews',
  TRY_SORT_RECENT: 'psight:trySortRecent',
  PING_CONTENT: 'psight:pingContent'
};

export const PHASE = {
  OPENING: 'opening',
  SORTING: 'sorting',
  COLLECTING: 'collecting',
  REFINING: 'refining',
  ANALYZING: 'analyzing',
  DONE: 'done',
  ERROR: 'error',
  CANCELLED: 'cancelled'
};

export const STORAGE_KEYS = {
  GEMINI_API_KEY: 'psight_gemini_api_key',
  GEMINI_MODEL: 'psight_gemini_model',
  MASK_AUTHOR: 'psight_mask_author',
  LAST_RESULT: 'psight_last_result'
};

export const DEFAULT_MODEL = 'gemini-flash-latest';

export const PLAY_STORE_DETAILS_PATTERN = /^https:\/\/play\.google\.com\/store\/apps\/details/;

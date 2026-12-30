/**
 * Shapes of MakerWorld API answers, limited to the fields this server reads. The API is
 * undocumented, so every field is optional and the mappers tolerate gaps.
 */

export interface Page<T> {
  total?: number;
  hits?: T[] | null;
  hasNext?: boolean;
}

export interface Creator {
  uid?: number;
  name?: string;
  handle?: string;
  avatar?: string;
  fanCount?: number;
  followCount?: number;
  certificated?: boolean;
  level?: number;
  isFollowed?: boolean;
}

export interface Picture {
  name?: string;
  url?: string;
}

export interface ModelFile {
  modelName?: string;
  modelSize?: number;
  modelType?: string;
  modelUpdateTime?: string;
  isDir?: boolean;
  note?: string;
  /** Key of the file for the download call (`/design/{id}/model?key=`). */
  unikey?: string;
  children?: ModelFile[] | null;
}

export interface Compatibility {
  devModelName?: string;
  devProductName?: string;
  nozzleDiameter?: number;
}

export interface Filament {
  type?: string;
  color?: string;
  usedM?: string;
  usedG?: string;
}

export interface Plate {
  index?: number;
  name?: string;
  prediction?: number;
  weight?: number;
  filaments?: Filament[] | null;
  thumbnail?: Picture;
}

export interface InstanceModelInfo {
  f3mf?: { name?: string; size?: number };
  compatibility?: Compatibility;
  otherCompatibility?: Compatibility[] | null;
  plates?: Plate[] | null;
  projectSettings?: { layerHeight?: string; wallLoops?: string; sparseInfillDensity?: string };
  auxiliaryBom?: Picture[] | null;
  auxiliaryGuide?: Picture[] | null;
  auxiliaryOther?: Picture[] | null;
}

/** A print profile ("instance"): one sliced, printable version of a model. */
export interface Instance {
  id?: number;
  profileId?: number;
  title?: string;
  summary?: string;
  status?: number;
  createTime?: string;
  publishTime?: string;
  prediction?: number;
  weight?: number;
  cover?: string;
  materialCnt?: number;
  materialColorCnt?: number;
  needAms?: boolean;
  isDefault?: boolean;
  plateCnt?: number;
  instanceFilaments?: Filament[] | null;
  instanceCreator?: Creator;
  ratingScoreTotal?: number;
  ratingCount?: number;
  /** JSON text: stars → number of ratings. */
  rateingInfo?: string;
  downloadCount?: number;
  printCount?: number;
  isOfficial?: boolean;
  hasZipStl?: boolean;
  pictures?: Picture[] | null;
  compatibility?: Compatibility;
  otherCompatibility?: Compatibility[] | null;
  extention?: { modelInfo?: InstanceModelInfo };
}

/** A model in a list (search, section, related, collection, user's models). */
export interface DesignHit {
  id?: number;
  designType?: number;
  title?: string;
  slug?: string;
  cover?: string;
  coverUrl?: string;
  likeCount?: number;
  collectionCount?: number;
  printCount?: number;
  downloadCount?: number;
  commentCount?: number;
  designCreator?: Creator;
  createTime?: string;
  nsfw?: boolean;
  license?: string;
  tags?: string[] | null;
  isStaffPicked?: boolean;
  isExclusive?: boolean;
  isOfficial?: boolean;
  is_official?: boolean;
  isPointRedeemable?: boolean;
  is_point_redeemable?: boolean;
  isAIGC?: boolean;
  hasLike?: boolean;
  hasCollect?: boolean;
  instances?: Instance[] | null;
}

export interface Category {
  id?: number;
  name?: string;
  slug?: string;
}

export interface CategoryNode extends Category {
  desc?: string;
  children?: CategoryNode[] | null;
}

export interface OriginalRef {
  link?: string;
  author?: string;
  title?: string;
  designId?: number;
  license?: string;
}

export interface DesignDetail extends DesignHit {
  summary?: string;
  categories?: Category[] | null;
  modelId?: string;
  license?: string;
  allowReCreation?: boolean;
  originals?: OriginalRef[] | null;
  updateTime?: string;
  defaultInstanceId?: number;
  isPrintable?: boolean;
  rawModelFileDownloadCount?: number;
  designExtension?: {
    design_pictures?: Picture[] | null;
    model_files?: ModelFile[] | null;
    design_bom?: Picture[] | null;
    design_guide?: Picture[] | null;
    boms_needed?: boolean;
  };
  paidSetting?: { isPaid?: boolean };
  pointRedeemDetail?: { price?: number };
  contest?: { contestId?: number; contestName?: string; rank?: number };
  instances?: Instance[] | null;
}

export interface NavItem {
  name?: string;
  key?: string;
  /** 1 = personal feed, 2 = public list, 3 = following feed. */
  type?: number;
}

export interface HomepageNav {
  navs?: NavItem[] | null;
}

export interface FilterOption {
  displayName?: string;
  value?: string;
  group?: string;
}

export interface FilterNode {
  name?: string;
  displayName?: string;
  option?: FilterOption[] | null;
  children?: FilterNode[] | null;
}

export interface SearchConfig {
  orderBy?: Record<string, { name?: string; displayName?: string }[]>;
  filter?: { design?: FilterNode[] | null };
  filaments?: string[] | null;
}

export interface RatingReply {
  id?: number;
  content?: string;
  creator?: Creator;
  /** Comments and their replies name the author here instead of in `creator` (checked live, 2 December 2026). */
  user?: Creator;
  createTime?: string;
}

export interface CommentBody {
  id?: number;
  creator?: Creator;
  /** Comments name the author here, ratings in `creator` (checked live, 2 December 2026). */
  user?: Creator;
  content?: string;
  score?: number;
  images?: string[] | null;
  replyCount?: number;
  likeCount?: number;
  createTime?: string;
  successPrinted?: boolean;
  instanceId?: number;
  instInfo?: { id?: number; title?: string };
  instRatingReply?: RatingReply[] | null;
  commentReply?: RatingReply[] | null;
  lowScoreReasons?: { reason?: string }[] | null;
}

export interface CommentHit {
  /** 1 = comment, 2 = rating of a print profile. */
  type?: number;
  ratingItem?: CommentBody | null;
  comment?: CommentBody | null;
}

export interface UserHit extends Creator {
  createTime?: string;
  MWCount?: { designCount?: number; myDesignDownloadCount?: number };
}

export interface UserProfile extends Creator {
  likeCount?: number;
  collectionCount?: number;
  downloadCount?: number;
  boostGained?: number;
  favoritesCount?: number;
  isOfficial?: boolean;
  winContestTimes?: number;
  featuredDesignCnt?: number;
  personal?: {
    bio?: string;
    links?: string[] | null;
    userLevel?: { level?: number };
    designsInfo?: { id?: number; title?: string; slug?: string }[] | null;
  };
  MWCount?: {
    designCount?: number;
    myDesignDownloadCount?: number;
    myDesignPrintCount?: number;
    myInstanceDownloadCount?: number;
    myInstancePrintCount?: number;
  };
}

export interface CollectionHit {
  id?: number;
  title?: string;
  slug?: string;
  description?: string;
  creator?: Creator;
  likeCount?: number;
  designCnt?: number;
  tags?: string[] | null;
  isDefault?: boolean;
  /** 1 = private, 2 = public (as seen so far). */
  status?: number;
}

export interface CommentReplies {
  comment?: CommentBody | null;
  replies?: RatingReply[] | null;
}

export interface ContestHit {
  id?: number;
  contestName?: string;
  contestDesc?: string;
  theme?: string;
  themeDesc?: string;
  startTime?: string;
  endTime?: string;
  publicityTime?: string;
  /** 1 = upcoming, 2 = running, 3 = judging, 4 = ended (as seen so far). */
  status?: number;
  contestantsCount?: number;
  incentiveInfo?: { rank?: number; reward?: string; count?: number }[] | null;
  awardedDesigns?: DesignHit[] | null;
  hotDesigns?: DesignHit[] | null;
  specificGuideLines?: string;
  judgingCriteria?: string;
  isRemixOnly?: boolean;
  allowedLicenses?: string[] | null;
}

export interface ContestDetail {
  contest?: ContestHit | null;
}

export interface PostBody {
  id?: number;
  user?: Creator;
  /** JSON text with rich-text nodes. */
  content?: string;
  title?: string;
  images?: string[] | null;
  designId?: number;
  design?: DesignHit | null;
  likeCount?: number;
  commentCount?: number;
  publishTime?: string;
}

export interface PostHit {
  id?: string;
  type?: number;
  post?: { type?: number; post?: PostBody | null } | null;
}

// ------------------------------------------------------------------ account (needs a token)

export interface MyProfile extends UserProfile {
  /** Points balance. */
  point?: number;
  boost?: number;
  myLikeCount?: number;
  defaultLicense?: string;
}

export interface MyCollection {
  id?: number;
  title?: string;
  /** 1 = private, 2 = public (as seen so far). */
  status?: number;
  isDefault?: boolean;
  designCnt?: number;
}

export interface MyCollections {
  total?: number;
  hits?: MyCollection[] | null;
  default?: MyCollection | null;
}

export interface HistoryHit {
  design?: DesignHit | null;
}

export interface MessageCount {
  total?: number;
  unreadTotal?: number;
  commentCount?: number;
  designCount?: number;
  systemCount?: number;
  deviceCount?: number;
  communityCount?: number;
  noticeCount?: number;
  messageCount?: number;
  IMUnreadCount?: number;
}

export interface MyRating {
  id?: number;
  /** As seen so far: 1 = waiting for a rating, 2 = rated. */
  status?: number;
  score?: number;
  content?: string;
  images?: string[] | null;
  createTime?: string;
  latestEditTime?: string;
  designId?: number;
  instanceId?: number;
  successPrinted?: boolean;
  userCanRating?: boolean;
  design?: { id?: number; title?: string; slug?: string } | null;
  instance?: { id?: number; title?: string } | null;
}

export interface DesignCollections {
  designId?: number;
  favoritesIds?: (number | string)[] | null;
}

/** Answer of the download calls: a signed URL that is valid for a short time. */
export interface DownloadInfo {
  name?: string;
  url?: string;
}

export interface CreatedCollection {
  id?: number;
}

export interface CreatedComment {
  id?: number;
}

/** Answer of `POST /design-user-service/my/upload`: presigned PUT URLs in the order of the names. */
export interface UploadUrls {
  urls?: string[] | null;
  /** Host the uploaded files are served from (replaces the upload host). */
  cdnPrefix?: string;
}

export interface ProcessTask {
  taskId?: string | number;
}

export interface ProcessStatus {
  resultList?: { status?: string }[] | null;
}

/** A picture of a draft. `isRealLifePhoto: 1` marks a photo of a printed copy. */
export interface DraftPicture {
  name?: string;
  url?: string;
  isRealLifePhoto?: number;
}

export interface DraftModelFile extends ModelFile {
  modelUrl?: string;
  thumbnailName?: string;
  thumbnailUrl?: string;
  thumbnailSize?: number;
  isAutoGenerated?: boolean;
  protected?: boolean;
  scadConfig?: string;
}

/**
 * A model draft as `GET /design-service/my/draft/{id}` returns it. The website sends the whole
 * object back when it saves, so unknown fields are kept as they are.
 */
export interface Draft {
  id?: number;
  designId?: number;
  title?: string;
  summary?: string;
  categoryId?: number | null;
  tags?: string[] | null;
  cover?: string;
  license?: string;
  modelSource?: string;
  status?: number;
  modelFiles?: DraftModelFile[] | null;
  designPictures?: DraftPicture[] | null;
  realPictures?: DraftPicture[] | null;
  createTime?: string;
  updateTime?: string;
  [key: string]: unknown;
}

export interface CreatedDraft {
  id?: number;
}

export type V3DraftType = "newDesign" | "editDesign" | "newInstance" | "editInstance";

/** License IDs used in MakerWorld v3 `modelSetting.licenseId` (verified against `/design/license`). */
export const V3_LICENSE_IDS = {
  CC0: 1,
  BY: 2,
  "BY-SA": 3,
  "BY-NC": 4,
  "BY-NC-SA": 5,
  "BY-ND": 6,
  "BY-NC-ND": 7,
  "Standard Digital File License": 8,
  "MakerWorld Exclusive License": 9,
  "Standard Digital File License - Community Use": 10,
  "Standard Digital File License - Platform Print Only (SDFL-PPO)": 11,
} as const satisfies Record<string, number>;

const V3_LICENSE_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(V3_LICENSE_IDS).map(([name, id]) => [id, name]),
);

export const v3LicenseName = (id?: number): string | undefined => (id ? V3_LICENSE_NAMES[id] : undefined);

export interface V3DraftCountItem {
  status?: string;
  count?: number;
}

export interface V3DraftCountResponse {
  countList?: V3DraftCountItem[] | null;
  editDraftId?: number;
}

export interface V3PictureEntry {
  name?: string;
  url?: string;
  isRealLifePhoto?: number;
  isCompression?: number;
}

export interface V3ModelFileRef {
  name?: string;
  size?: number;
  url?: string;
  instanceId?: number;
  profileId?: number;
  f3MfId?: string;
  profileId2d?: string;
  isNew?: boolean;
  [key: string]: unknown;
}

export interface V3OriginModelFile {
  unikey?: string;
  modelName?: string;
  modelFileName?: string;
  modelType?: string;
  modelSize?: number;
  modelUrl?: string;
  modelUpdateTime?: string;
  thumbnailName?: string;
  thumbnailSize?: number;
  thumbnailUrl?: string;
  note?: string;
  protected?: boolean;
  isDir?: boolean;
  dirName?: string;
  isAutoGenerated?: boolean;
  scadStatus?: number;
  scadConfig?: string;
  children?: V3OriginModelFile[] | null;
  [key: string]: unknown;
}

export interface V3ModelAssets {
  modelFiles?: V3ModelFileRef[] | null;
  originModelFiles?: V3OriginModelFile[] | null;
  cyberBrick?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface V3ModelBaseInfo {
  title?: string;
  summary?: string;
  categoryId?: number | null;
  tags?: string[] | null;
  cover?: string;
  coverType?: number;
  coverPortrait?: string;
  realPictures?: V3PictureEntry[] | null;
  designPictures?: V3PictureEntry[] | null;
  designVideo?: V3PictureEntry[] | null;
  designGuide?: V3PictureEntry[] | null;
  designOther?: V3PictureEntry[] | null;
  [key: string]: unknown;
}

export interface V3ModelSetting {
  modelSource?: string;
  originals?: unknown[] | null;
  licenseId?: number;
  designPrivate?: number;
  [key: string]: unknown;
}

export interface V3PublishSetting {
  publishWay?: number;
  publishTime?: number;
  designUpdateMsg?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface V3ModelInstance {
  model3MF?: V3ModelFileRef;
  platesPics?: string[] | null;
  instanceBaseInfo?: {
    instanceName?: string;
    instanceSummary?: string;
    auxiliaryPictures?: V3PictureEntry[] | null;
    [key: string]: unknown;
  };
  instancePrivate?: number;
  [key: string]: unknown;
}

export interface DraftExtInfo {
  modelAssets?: V3ModelAssets;
  modelBaseInfo?: V3ModelBaseInfo;
  modelInstanceList?: V3ModelInstance[] | null;
  modelSetting?: V3ModelSetting;
  packageVersionList?: unknown[] | null;
  publishSetting?: V3PublishSetting;
  otherInfo?: Record<string, unknown>;
  editDraftDesignInfo?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface V3DraftInfo {
  draftId?: number;
  createTime?: number;
  updateTime?: number;
  modelId?: string;
  uid?: number;
  status?: number;
  title?: string;
  cover?: string;
  resultType?: number;
  resultDesc?: string;
  designId?: number;
  instanceId?: number;
  designType?: number;
  version?: number;
  draftExtInfo?: DraftExtInfo;
  [key: string]: unknown;
}

export interface V3DraftDetailResponse {
  draftInfo?: V3DraftInfo;
}

export interface SlicerDeviceCompat {
  dev_model_name?: string;
  dev_product_name?: string;
  nozzle_diameter?: number;
  devModelName?: string;
  devProductName?: string;
  nozzleDiameter?: number;
  [key: string]: unknown;
}

export interface SlicerCompatibilityResponse {
  compatibility?: SlicerDeviceCompat | null;
  other_compatibility?: SlicerDeviceCompat[] | null;
  otherCompatibility?: SlicerDeviceCompat[] | null;
}

export interface GenerateModelIdRequest {
  title: string;
  draftType: V3DraftType;
  designId?: number;
}

export interface GenerateModelIdResponse {
  modelId?: string;
  id?: string;
}

export interface SliceBatchItem {
  bizKey: string;
  modelFile: string;
  designType?: number;
  title?: string;
}

export interface StartSliceRequest {
  bizType: "draft_submit";
  draftType: V3DraftType;
  modelId: string;
  requestList: SliceBatchItem[];
}

export interface StartSliceResponse {
  errCode?: number;
  errMsg?: string;
  [key: string]: unknown;
}

export interface QuerySliceRequest {
  modelId: string;
  requestList: { bizType: "draft_submit"; bizKey: string }[];
}

export interface SliceQueryItem {
  bizKey?: string;
  status?: string;
  profileId?: number;
  sliceResult?: string;
  errorMsg?: string;
  errMsg?: string;
  error?: string;
  [key: string]: unknown;
}

export interface QuerySliceResponse {
  errCode?: number;
  errMsg?: string;
  modelSliceEntityList?: SliceQueryItem[] | null;
  [key: string]: unknown;
}

export interface ProfileFileResponse {
  f3mf?: { name?: string; url?: string } | null;
}

/** A picture sent with the message a turn answers, small enough to travel with every model call. */
export interface TurnPicture {
  mediaType: string;
  /** Base64. */
  data: string;
}

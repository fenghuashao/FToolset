export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonArray = JsonValue[];

export type DetectedFormat = 'json' | 'url-params' | 'xml' | 'yaml';

export interface JsonParseErrorInfo {
  readonly code?: 'unsafe-number';
  readonly message: string;
  readonly line: number;
  readonly column: number;
}

export type StrictJsonResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly error: JsonParseErrorInfo };

export type AutoConvertResult =
  | {
      readonly ok: true;
      readonly value: JsonValue;
      readonly formatted: string;
      readonly format: DetectedFormat;
    }
  | {
      readonly ok: false;
      readonly format: DetectedFormat;
      readonly error: JsonParseErrorInfo;
    };

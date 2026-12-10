/**
 * Resolver composition.
 *
 * Each domain file owns its Query and Mutation fields plus the field resolvers
 * of its types. They are merged per top-level key: spreading the modules into
 * one object would let a later module's `Query` silently replace an earlier one.
 */

import { DateTimeScalar } from "../scalars.js";
import { academicResolvers } from "./academic.js";
import { analyticsResolvers } from "./analytics.js";
import { bookResolvers } from "./book.js";
import { ebookResolvers } from "./ebook.js";
import { borrowResolvers } from "./borrow.js";
import { authorResolvers, categoryResolvers } from "./catalog.js";
import { fineResolvers } from "./fine.js";
import { importResolvers } from "./imports.js";
import { institutionResolvers } from "./institution.js";
import { notificationResolvers } from "./notification.js";
import { reservationResolvers } from "./reservation.js";
import { reviewResolvers } from "./review.js";
import { storageResolvers } from "./storage.js";
import { uploadResolvers } from "./upload.js";
import { userResolvers } from "./user.js";

type ResolverMap = Record<string, Record<string, unknown>>;

const modules: ResolverMap[] = [
  institutionResolvers,
  userResolvers,
  bookResolvers,
  authorResolvers,
  categoryResolvers,
  borrowResolvers,
  reviewResolvers,
  uploadResolvers,
  fineResolvers,
  reservationResolvers,
  analyticsResolvers,
  notificationResolvers,
  academicResolvers,
  storageResolvers,
  ebookResolvers,
  importResolvers,
];

function merge(maps: ResolverMap[]): ResolverMap {
  const merged: ResolverMap = {};
  for (const map of maps) {
    for (const [typeName, fields] of Object.entries(map)) {
      const target = (merged[typeName] ??= {});
      for (const [field, resolver] of Object.entries(fields)) {
        if (field in target) throw new Error(`Resolver ${typeName}.${field} is defined twice`);
        target[field] = resolver;
      }
    }
  }
  return merged;
}

export const resolvers = { ...merge(modules), DateTime: DateTimeScalar };

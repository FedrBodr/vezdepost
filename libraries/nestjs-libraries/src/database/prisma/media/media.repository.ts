import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { parse } from 'path';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';

// A MOV that could not be converted is no media: only the uploader polling its
// status needs the row, for the reason
const FAILED_CONVERSION = { status: 'failed', name: { endsWith: '.mov' } };

@Injectable()
export class MediaRepository {
  constructor(
    private _media: PrismaRepository<'media'>,
    private _transaction: PrismaTransaction
  ) {}

  saveFile(org: string, fileName: string, filePath: string, originalName?: string) {
    return this._media.model.media.create({
      data: {
        organization: {
          connect: {
            id: org,
          },
        },
        name: fileName,
        path: filePath,
        originalName: originalName || null,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        status: true,
      },
    });
  }

  startProcessing(org: string, id: string) {
    return this._media.model.media.update({
      where: { id, organizationId: org },
      data: { status: 'processing', processingError: null },
      select: { id: true, status: true },
    });
  }

  finishProcessing(
    org: string,
    id: string,
    data: { name?: string; path?: string; fileSize?: number; error?: string }
  ) {
    return this._media.model.media.update({
      where: { id, organizationId: org },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.path ? { path: data.path } : {}),
        ...(data.fileSize ? { fileSize: data.fileSize } : {}),
        status: data.error ? 'failed' : 'ready',
        processingError: data.error || null,
      },
      select: { id: true, status: true },
    });
  }

  // Deletes a media that is still processed and that no post uses; otherwise
  // tells what is in the way. The first query has to be a write: it locks the
  // row, so the end of the processing waits for the answer. After a mere read
  // the processing could end in between, and a ready media would be deleted
  cancelProcessing(
    org: string,
    media: { id: string; name: string },
    error: string
  ) {
    return this._transaction.model.$transaction(async (tx) => {
      const held = await tx.media.updateMany({
        where: {
          id: media.id,
          organizationId: org,
          deletedAt: null,
          status: 'processing',
        },
        data: { updatedAt: new Date() },
      });

      // Comments of a thread are posts as well. The media is in the JSON of the
      // attachments or of the settings (a cover), or its URL is in the text. The
      // conversion changes the extension of the file, so it is left out
      const used = await tx.post.findFirst({
        where: {
          organizationId: org,
          deletedAt: null,
          OR: [media.id, parse(media.name).name].flatMap((contains) => [
            { image: { contains } },
            { settings: { contains } },
            { content: { contains } },
          ]),
        },
        select: { id: true },
      });
      if (used) {
        return 'used' as const;
      }
      if (!held.count) {
        return 'finished' as const;
      }

      await tx.media.update({
        where: { id: media.id, organizationId: org },
        data: {
          status: 'failed',
          processingError: error,
          deletedAt: new Date(),
        },
        select: { id: true },
      });
      return 'cancelled' as const;
    });
  }

  getMediaStatus(org: string, id: string) {
    return this._media.model.media.findFirst({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        status: true,
        processingError: true,
      },
    });
  }

  getMediaPaths(ids: string[]) {
    return this._media.model.media.findMany({
      where: { id: { in: ids } },
      select: { id: true, path: true, thumbnail: true },
    });
  }

  getMediaById(id: string) {
    return this._media.model.media.findUnique({
      where: {
        id,
      },
    });
  }

  deleteMedia(org: string, id: string) {
    return this._media.model.media.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  saveMediaInformation(org: string, data: SaveMediaInformationDto) {
    return this._media.model.media.update({
      where: {
        id: data.id,
        organizationId: org,
      },
      data: {
        alt: data.alt,
        thumbnail: data.thumbnail,
        thumbnailTimestamp: data.thumbnailTimestamp,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        alt: true,
        thumbnail: true,
        path: true,
        thumbnailTimestamp: true,
      },
    });
  }

  async getMedia(org: string, page: number, search?: string) {
    const pageNum = (page || 1) - 1;
    const trimmedSearch = search?.trim();
    const searchFilter = trimmedSearch
      ? {
          originalName: {
            contains: trimmedSearch,
            mode: 'insensitive' as const,
          },
        }
      : {};
    const query = {
      where: {
        organization: {
          id: org,
        },
        deletedAt: null,
        status: { not: 'processing' },
        NOT: FAILED_CONVERSION,
        ...searchFilter,
      },
    };
    const pages = Math.ceil((await this._media.model.media.count(query)) / 18);
    const results = await this._media.model.media.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
        // still being normalized: it shows up once the workflow releases it
        status: { not: 'processing' },
        NOT: FAILED_CONVERSION,
        ...searchFilter,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        thumbnailTimestamp: true,
        createdAt: true,
      },
      skip: pageNum * 18,
      take: 18,
    });

    return {
      pages,
      results,
    };
  }
}

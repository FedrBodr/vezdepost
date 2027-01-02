import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import compression from 'compression';
import { Request, Response } from 'express';
import { ObjectStorageDelivery } from '@gitroom/nestjs-libraries/upload/object.storage.delivery';

// The files go out as they are, like from nginx: a compressed part of a file is
// not the part that was asked for
export const compressible = (req: Request, res: Response) =>
  !req.path.startsWith('/uploads/') && compression.filter(req, res);

// The links of the uploads are open to everyone, so there is no sign-in here.
// nginx asks only for the files that are not on the disk.
@ApiTags('Uploads')
@Controller('/uploads')
export class UploadsController {
  constructor(private _objectStorageDelivery: ObjectStorageDelivery) {}

  @Get('/{*path}')
  serve(
    @Req() req: Request,
    @Res() res: Response,
    @Param('path') path?: string[]
  ) {
    return this._objectStorageDelivery.serve(
      req,
      res,
      ([] as string[]).concat(path ?? []).join('/')
    );
  }
}

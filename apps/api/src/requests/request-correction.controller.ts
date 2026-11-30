import {
  BadRequestException,
  Controller,
  Param,
  Post,
  UploadedFiles,
} from '@nestjs/common';
import { CurrentUser, type SessionUser } from '../auth/session-user.js';
import {
  DocumentUpload,
  type UploadedFields,
} from '../documents/upload-check.js';
import { ROPA_REQUIRED } from './request-response.controller.js';
import { RequestCorrectionService } from './request-correction.service.js';

@Controller('requests')
export class RequestCorrectionController {
  constructor(private readonly corrections: RequestCorrectionService) {}

  // The provider's corrected RoPA entry (Sprint 3 spec §10). Multipart, one
  // file in `ropaDocument`; nothing else in the body is read, so the
  // position can never change.
  @Post(':id/corrections')
  @DocumentUpload([{ name: 'ropaDocument', maxCount: 1 }])
  correct(
    @CurrentUser() user: SessionUser,
    @Param('id') id: string,
    @UploadedFiles() files: UploadedFields,
  ): Promise<{ status: 'UNDER_AUTOMATED_REVIEW' }> {
    const ropaFile = files?.ropaDocument?.[0];
    if (!ropaFile) throw new BadRequestException(ROPA_REQUIRED);
    return this.corrections.correct(user, id, ropaFile);
  }
}

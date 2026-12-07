import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AssetMediaResponseDto } from 'src/dtos/asset-media-response.dto.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetEditsCopyDto, PhotoRetouchPreviewDto } from 'src/dtos/editing.dto.js';
import { ApiTag, Permission, RouteKey } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { PhotoEditorService } from 'src/services/photo-editor.service.js';
import { PhotoRetouchService } from 'src/services/photo-retouch.service.js';
import { UUIDParamDto } from 'src/validation.js';

@ApiTags(ApiTag.Assets)
@Controller(RouteKey.Asset)
export class PhotoEditorController {
  constructor(
    private service: PhotoEditorService,
    private retouch: PhotoRetouchService,
  ) {}

  @Post(':id/edits/suggest')
  @Authenticated({ permission: Permission.AssetEditCreate })
  suggestRetouch(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() dto: PhotoRetouchPreviewDto) {
    return this.retouch.suggest(auth, id, dto.preview);
  }

  @Post(':id/edits/copy')
  @Authenticated({ permission: Permission.AssetUpload })
  saveEditedCopy(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: AssetEditsCopyDto,
  ): Promise<AssetMediaResponseDto> {
    return this.service.saveCopy(auth, id, dto);
  }
}

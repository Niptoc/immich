import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Post, Put, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  CollageCatalogResponseDto,
  CollageImportDto,
  CollageOpenDto,
  CollageOperationResponseDto,
  CollagePublishDto,
  CollageRatingDto,
  CollageResourceDto,
  CollageResourceResponseDto,
  CollageStartDto,
  CollageThemeResponseDto,
  CollageThemeSaveDto,
  CollageBackgroundNameDto,
  CollageBackgroundResponseDto,
  CollageBackgroundImageParamDto,
} from 'src/dtos/collage.dto.js';
import { Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { CollageService } from 'src/services/collage.service.js';
import { UUIDParamDto } from 'src/validation.js';

@ApiTags('Collage')
@Controller('collages')
export class CollageController {
  constructor(private service: CollageService) {}
  @Post('open')
  @Authenticated({ permission: Permission.AssetRead })
  @Header('Cache-Control', 'no-store')
  openCollage(@Auth() auth: AuthDto, @Body() dto: CollageOpenDto): Promise<CollageCatalogResponseDto> {
    return this.service.open(auth, dto.assetIds);
  }
  @Post('themes')
  @Authenticated({ permission: Permission.AssetUpload })
  async createCollageTheme(@Auth() auth: AuthDto, @Body() dto: CollageThemeSaveDto): Promise<CollageThemeResponseDto> {
    return (await this.service.writeTheme(auth, dto))!;
  }
  @Put('themes/:id')
  @Authenticated({ permission: Permission.AssetUpload })
  async updateCollageTheme(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: CollageThemeSaveDto,
  ): Promise<CollageThemeResponseDto> {
    return (await this.service.writeTheme(auth, dto, id))!;
  }
  @Delete('themes/:id')
  @Authenticated({ permission: Permission.AssetUpload })
  deleteCollageTheme(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.remove(auth, id);
  }
  @Post('themes/import')
  @Authenticated({ permission: Permission.AssetUpload })
  async importCollageTheme(@Auth() auth: AuthDto, @Body() dto: CollageImportDto): Promise<CollageThemeResponseDto> {
    return (await this.service.importTheme(auth, dto))!;
  }
  @Get('themes/:id/export')
  @Authenticated({ permission: Permission.AssetRead })
  @Header('Cache-Control', 'no-store')
  exportCollageTheme(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto) {
    return this.service.exportTheme(auth, id);
  }
  @Put('themes/:id/rating')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated({ permission: Permission.AssetRead })
  rateCollageTheme(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() dto: CollageRatingDto): Promise<void> {
    return this.service.rate(auth, id, dto.rating);
  }
  @Get('themes/:id/preview')
  @Authenticated({ permission: Permission.AssetRead })
  async previewCollageTheme(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Res() res: Response) {
    res
      .type('image/webp')
      .header('Cache-Control', 'private, no-store')
      .send(await this.service.preview(auth, id));
  }
  @Post('resources')
  @Authenticated({ permission: Permission.AssetUpload })
  addCollageResource(@Auth() auth: AuthDto, @Body() dto: CollageResourceDto): Promise<CollageResourceResponseDto> {
    return this.service.addResource(auth, dto.data, dto.name);
  }
  @Get('backgrounds')
  @Authenticated({ permission: Permission.AssetRead })
  @Header('Cache-Control', 'private, no-store')
  listCollageBackgrounds(@Auth() auth: AuthDto): Promise<CollageBackgroundResponseDto[]> {
    return this.service.backgrounds(auth);
  }
  @Put('backgrounds/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated({ permission: Permission.AssetUpload })
  renameCollageBackground(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: CollageBackgroundNameDto,
  ): Promise<void> {
    return this.service.renameBackground(auth, id, dto.name);
  }
  @Delete('backgrounds/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated({ permission: Permission.AssetUpload })
  removeCollageBackground(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.removeBackground(auth, id);
  }
  @Post('backgrounds/:id/publication')
  @Authenticated({ admin: true, permission: Permission.CollagePublish })
  publishCollageBackground(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
  ): Promise<CollageBackgroundResponseDto> {
    return this.service.publishBackground(auth, id);
  }
  @Get('backgrounds/:id/preview')
  @Authenticated({ permission: Permission.AssetRead })
  async previewCollageBackground(
    @Auth() auth: AuthDto,
    @Param() { id }: CollageBackgroundImageParamDto,
    @Res() res: Response,
  ) {
    res
      .type('image/webp')
      .header('Cache-Control', 'private, no-store')
      .send(await this.service.backgroundPreview(auth, id));
  }
  @Get('resources/:id')
  @Authenticated({ permission: Permission.AssetRead })
  async getCollageResource(
    @Auth() auth: AuthDto,
    @Param() { id }: CollageBackgroundImageParamDto,
    @Res() res: Response,
  ) {
    res
      .type('image/png')
      .header('Cache-Control', 'private, no-store')
      .send(await this.service.resourceBytes(auth, id));
  }
  @Get('originals/:id')
  @Authenticated({ permission: Permission.AssetDownload })
  async getCollageOriginal(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Res() res: Response) {
    res
      .type('image/png')
      .header('Cache-Control', 'private, no-store')
      .send(await this.service.original(auth, id));
  }
  @Post('operations')
  @Authenticated({ permission: Permission.AssetUpload })
  createCollageOperation(@Auth() auth: AuthDto, @Body() dto: CollageStartDto): Promise<CollageOperationResponseDto> {
    return this.service.start(auth, dto);
  }
  @Get('operations/:id')
  @Authenticated({ permission: Permission.AssetUpload })
  @Header('Cache-Control', 'no-store')
  getCollageOperation(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<CollageOperationResponseDto> {
    return this.service.status(auth, id);
  }
  @Post('operations/:id/run')
  @Authenticated({ permission: Permission.AssetUpload })
  runCollageOperation(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<CollageOperationResponseDto> {
    return this.service.run(auth, id);
  }
  @Post('operations/:id/cancel')
  @Authenticated({ permission: Permission.AssetUpload })
  cancelCollageOperation(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<CollageOperationResponseDto> {
    return this.service.cancel(auth, id);
  }
}
@ApiTags('Collage')
@Controller('admin/collages')
export class CollageAdminController {
  constructor(private service: CollageService) {}
  @Put('themes/:id/publication')
  @Authenticated({ admin: true, permission: Permission.CollagePublish })
  publishCollageTheme(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: CollagePublishDto,
  ): Promise<CollageThemeResponseDto> {
    return this.service.publish(auth, id, dto.published);
  }
}

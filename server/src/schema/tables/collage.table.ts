import type { CollageDocument, CollageTheme } from '@immich/sdk';
import {
  Check,
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Index,
  PrimaryGeneratedColumn,
  Table,
  Unique,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('collage_theme')
@Unique({ columns: ['ownerId', 'builtin'] })
export class CollageThemeTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', index: false }) ownerId!: string;
  @Column({ nullable: true }) builtin!: string | null;
  @Column({ type: 'uuid' }) revisionId!: string;
  @Column({ type: 'boolean', default: false }) published!: Generated<boolean>;
  @Column({ type: 'timestamp with time zone', nullable: true }) deletedAt!: Timestamp | null;
  @CreateDateColumn() createdAt!: Generated<Timestamp>;
}
@Table('collage_revision')
export class CollageRevisionTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => CollageThemeTable, { onDelete: 'CASCADE' }) themeId!: string;
  @Column({ type: 'jsonb' }) definition!: CollageTheme;
  @Column() checksum!: string;
  @CreateDateColumn() createdAt!: Generated<Timestamp>;
}
@Table('collage_resource')
@Unique({ columns: ['builtin'] })
@Unique({ columns: ['sourceId'] })
export class CollageResourceTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', nullable: true }) ownerId!: string | null;
  @Column({ default: 'Fond personnel' }) name!: Generated<string>;
  @Column({ default: 'personal' }) category!: Generated<string>;
  @Column({ nullable: true }) builtin!: string | null;
  @Column({ type: 'uuid', nullable: true }) sourceId!: string | null;
  @CreateDateColumn() createdAt!: Generated<Timestamp>;
}
@Table('collage_rating')
@Unique({ columns: ['userId', 'themeId'] })
@Check({ name: 'collage_rating_rating_check', expression: '(rating >= 0) AND (rating <= 5)' })
export class CollageRatingTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', index: false }) userId!: string;
  @ForeignKeyColumn(() => CollageThemeTable, { onDelete: 'CASCADE' }) themeId!: string;
  @Column({ type: 'integer' }) rating!: number;
}
@Table('collage_operation')
@Check({
  name: 'collage_operation_status_check',
  expression: "status IN ('pending','rendering','tagging','complete','cancelled','failed')",
})
export class CollageOperationTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE' }) userId!: string;
  @Column({ type: 'uuid' }) themeId!: string;
  @Column({ type: 'jsonb' }) document!: CollageDocument;
  @Column() fingerprint!: string;
  @Column() status!: string;
  @Column({ type: 'uuid', nullable: true }) assetId!: string | null;
  @Column({ nullable: true }) error!: string | null;
  @Column({ type: 'integer', default: 0 }) progress!: Generated<number>;
  @CreateDateColumn() createdAt!: Generated<Timestamp>;
}
@Table('collage_usage')
@Unique({ columns: ['operationId'] })
@Index({ name: 'collage_usage_user_theme_idx', columns: ['userId', 'themeId'] })
@Index({ name: 'collage_usage_week_idx', columns: ['usedAt', 'themeId'] })
export class CollageUsageTable {
  @PrimaryGeneratedColumn() id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', index: false }) userId!: string;
  @ForeignKeyColumn(() => CollageThemeTable, { onDelete: 'CASCADE' }) themeId!: string;
  @ForeignKeyColumn(() => CollageOperationTable, { onDelete: 'CASCADE', index: false }) operationId!: string;
  @Column({ type: 'uuid' }) revisionId!: string;
  @Column({ type: 'uuid' }) assetId!: string;
  @Column({ type: 'boolean' }) wasPublic!: boolean;
  @CreateDateColumn() usedAt!: Generated<Timestamp>;
}

import { knowledgeMigrations } from "./knowledge-migrations";
import type Database from "better-sqlite3";

export type Migration = { id: string; sql: string; unsafe?: boolean };

export function executeMigration(database: Database.Database, migration: Migration) {
  if (migration.unsafe) database.unsafeMode(true);
  try {
    database.exec(migration.sql);
  } finally {
    if (migration.unsafe) database.unsafeMode(false);
  }
}

export const migrations: Migration[] = [
  {
    id: "0001_initial",
    sql: `
      CREATE TABLE IF NOT EXISTS benches (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        osm_type TEXT NOT NULL,
        osm_id INTEGER NOT NULL,
        latitude REAL NOT NULL CHECK(latitude BETWEEN 45.7 AND 47.9),
        longitude REAL NOT NULL CHECK(longitude BETWEEN 5.7 AND 10.7),
        backrest INTEGER,
        armrest INTEGER,
        covered INTEGER,
        wheelchair INTEGER,
        seats INTEGER,
        material TEXT,
        direction_degrees REAL,
        operator TEXT,
        description TEXT,
        raw_tags TEXT NOT NULL DEFAULT '{}',
        active INTEGER NOT NULL DEFAULT 1,
        source_updated_at TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        UNIQUE(osm_type, osm_id)
      );
      CREATE INDEX IF NOT EXISTS benches_material_idx ON benches(material);
      CREATE VIRTUAL TABLE IF NOT EXISTS bench_spatial_index USING rtree(
        row_id, min_longitude, max_longitude, min_latitude, max_latitude
      );
      CREATE TRIGGER IF NOT EXISTS benches_spatial_insert AFTER INSERT ON benches BEGIN
        INSERT OR REPLACE INTO bench_spatial_index VALUES (new.row_id, new.longitude, new.longitude, new.latitude, new.latitude);
      END;
      CREATE TRIGGER IF NOT EXISTS benches_spatial_update AFTER UPDATE OF latitude, longitude ON benches BEGIN
        UPDATE bench_spatial_index SET min_longitude=new.longitude, max_longitude=new.longitude,
          min_latitude=new.latitude, max_latitude=new.latitude WHERE row_id=new.row_id;
      END;
      CREATE TRIGGER IF NOT EXISTS benches_spatial_delete AFTER DELETE ON benches BEGIN
        DELETE FROM bench_spatial_index WHERE row_id=old.row_id;
      END;

      CREATE TABLE IF NOT EXISTS bench_enrichments (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        elevation_meters REAL,
        in_forest INTEGER,
        canopy_percent REAL,
        distance_forest_meters REAL,
        distance_water_meters REAL,
        distance_path_meters REAL,
        distance_major_road_meters REAL,
        horizon_profile TEXT,
        sun_minutes_summer INTEGER,
        sun_minutes_winter INTEGER,
        sun_confidence TEXT NOT NULL DEFAULT 'niedrig',
        view_score REAL,
        view_confidence TEXT NOT NULL DEFAULT 'niedrig',
        view_components TEXT,
        pipeline_version TEXT,
        computed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS enrichments_view_idx ON bench_enrichments(view_score);

      CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        relation TEXT NOT NULL CHECK(relation IN ('exact','nearby')),
        provider TEXT NOT NULL,
        external_id TEXT,
        source_url TEXT NOT NULL,
        thumbnail_url TEXT NOT NULL,
        author TEXT,
        license TEXT,
        latitude REAL,
        longitude REAL,
        distance_meters REAL,
        title TEXT,
        fetched_at TEXT NOT NULL,
        UNIQUE(provider, external_id, bench_row_id)
      );

      CREATE TABLE IF NOT EXISTS ratings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        contributor_hash TEXT NOT NULL,
        overall INTEGER NOT NULL CHECK(overall BETWEEN 1 AND 5),
        view_score INTEGER NOT NULL CHECK(view_score BETWEEN 1 AND 5),
        comfort INTEGER NOT NULL CHECK(comfort BETWEEN 1 AND 5),
        quiet INTEGER NOT NULL CHECK(quiet BETWEEN 1 AND 5),
        note TEXT,
        visible INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(bench_row_id, contributor_hash)
      );
      CREATE INDEX IF NOT EXISTS ratings_bench_visible_idx ON ratings(bench_row_id, visible);

      CREATE TABLE IF NOT EXISTS corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        contributor_hash TEXT NOT NULL,
        field TEXT NOT NULL,
        proposed_value TEXT NOT NULL,
        note TEXT,
        visible INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS corrections_bench_visible_idx ON corrections(bench_row_id, visible);

      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target_type TEXT NOT NULL CHECK(target_type IN ('rating','correction')),
        target_id INTEGER NOT NULL,
        contributor_hash TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(target_type, target_id, contributor_hash)
      );
      CREATE TABLE IF NOT EXISTS blocked_contributors (
        contributor_hash TEXT PRIMARY KEY,
        reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        key_hash TEXT NOT NULL,
        action TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(key_hash, action, window_start)
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS moderation_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pipeline_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        source_version TEXT,
        pipeline_version TEXT,
        stats TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
    `,
  },
  {
    id: "0002_seasonal_sun",
    sql: `
      ALTER TABLE bench_enrichments ADD COLUMN sun_minutes_spring INTEGER;
      ALTER TABLE bench_enrichments ADD COLUMN sun_minutes_autumn INTEGER;
      UPDATE bench_enrichments
        SET sun_minutes_spring = CAST((coalesce(sun_minutes_summer, 0) + coalesce(sun_minutes_winter, 0)) / 2 AS INTEGER),
            sun_minutes_autumn = CAST((coalesce(sun_minutes_summer, 0) + coalesce(sun_minutes_winter, 0)) / 2 AS INTEGER)
        WHERE sun_minutes_spring IS NULL;
    `,
  },
  {
    id: "0003_local_obstructions_and_view_context",
    sql: `
      ALTER TABLE bench_enrichments ADD COLUMN terrain_horizon_profile TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN obstruction_types TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN obstruction_distances TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN building_obstruction_percent REAL;
      ALTER TABLE bench_enrichments ADD COLUMN vegetation_obstruction_percent REAL;
      ALTER TABLE bench_enrichments ADD COLUMN distance_building_meters REAL;
      ALTER TABLE bench_enrichments ADD COLUMN building_count_100m INTEGER;
      ALTER TABLE bench_enrichments ADD COLUMN view_labels TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN view_sectors TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN context_source_version TEXT;

      CREATE TABLE IF NOT EXISTS environment_features (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('building','tree','water','forest','path','major_road')),
        subtype TEXT,
        center_latitude REAL NOT NULL,
        center_longitude REAL NOT NULL,
        min_latitude REAL NOT NULL,
        max_latitude REAL NOT NULL,
        min_longitude REAL NOT NULL,
        max_longitude REAL NOT NULL,
        height_meters REAL,
        raw_tags TEXT NOT NULL DEFAULT '{}',
        imported_at TEXT NOT NULL,
        UNIQUE(source, source_id, kind)
      );
      CREATE INDEX IF NOT EXISTS environment_kind_idx ON environment_features(kind);
      CREATE INDEX IF NOT EXISTS environment_imported_idx ON environment_features(source, imported_at);
      CREATE VIRTUAL TABLE IF NOT EXISTS environment_spatial_index USING rtree(
        row_id, min_longitude, max_longitude, min_latitude, max_latitude
      );
      CREATE TRIGGER IF NOT EXISTS environment_spatial_insert AFTER INSERT ON environment_features BEGIN
        INSERT OR REPLACE INTO environment_spatial_index VALUES (
          new.row_id, new.min_longitude, new.max_longitude, new.min_latitude, new.max_latitude
        );
      END;
      CREATE TRIGGER IF NOT EXISTS environment_spatial_update
        AFTER UPDATE OF min_longitude, max_longitude, min_latitude, max_latitude ON environment_features BEGIN
        UPDATE environment_spatial_index SET
          min_longitude=new.min_longitude, max_longitude=new.max_longitude,
          min_latitude=new.min_latitude, max_latitude=new.max_latitude
        WHERE row_id=new.row_id;
      END;
      CREATE TRIGGER IF NOT EXISTS environment_spatial_delete AFTER DELETE ON environment_features BEGIN
        DELETE FROM environment_spatial_index WHERE row_id=old.row_id;
      END;

      UPDATE bench_enrichments SET
        view_labels = CASE
          WHEN distance_water_meters < 120 THEN '["Seeblick","Weitsicht"]'
          WHEN view_score >= 85 THEN '["Bergblick","Weitsicht"]'
          WHEN view_score < 55 THEN '["Eingeschränkte Aussicht"]'
          ELSE '["Keine besondere Aussicht"]'
        END,
        building_obstruction_percent = 8.3,
        vegetation_obstruction_percent = coalesce(canopy_percent, 0) / 3,
        distance_building_meters = 42,
        building_count_100m = 5
      WHERE pipeline_version LIKE 'demo-%' AND view_labels IS NULL;
    `,
  },
  {
    id: "0004_elevation_provenance",
    sql: `
      ALTER TABLE bench_enrichments ADD COLUMN elevation_source TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN elevation_updated_at TEXT;
      UPDATE bench_enrichments
        SET elevation_source = CASE
              WHEN pipeline_version LIKE 'demo-%' THEN 'Demo'
              ELSE 'swissALTI3D-Raster'
            END,
            elevation_updated_at = computed_at
        WHERE elevation_meters IS NOT NULL AND elevation_source IS NULL;
      CREATE INDEX IF NOT EXISTS enrichments_missing_elevation_idx
        ON bench_enrichments(elevation_meters) WHERE elevation_meters IS NULL;
    `,
  },
  {
    id: "0005_exact_environment_and_visual_evidence",
    sql: `
      ALTER TABLE environment_features ADD COLUMN geometry_wkb BLOB;
      ALTER TABLE environment_features ADD COLUMN geometry_crs INTEGER NOT NULL DEFAULT 2056;
      ALTER TABLE environment_features ADD COLUMN source_version TEXT;
      ALTER TABLE environment_features ADD COLUMN source_updated_at TEXT;

      ALTER TABLE bench_enrichments ADD COLUMN land_context TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN waterfront INTEGER;
      ALTER TABLE bench_enrichments ADD COLUMN canopy_context TEXT;
      ALTER TABLE bench_enrichments ADD COLUMN canopy_share_3m REAL;
      ALTER TABLE bench_enrichments ADD COLUMN canopy_share_10m REAL;
      ALTER TABLE bench_enrichments ADD COLUMN canopy_share_25m REAL;
      ALTER TABLE bench_enrichments ADD COLUMN vegetation_median_height REAL;
      ALTER TABLE bench_enrichments ADD COLUMN vegetation_max_height REAL;
      ALTER TABLE bench_enrichments ADD COLUMN environment_computed_at TEXT;

      CREATE TABLE IF NOT EXISTS land_cover_features (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        class TEXT NOT NULL,
        geometry_wkb BLOB NOT NULL,
        geometry_crs INTEGER NOT NULL DEFAULT 2056,
        min_latitude REAL NOT NULL,
        max_latitude REAL NOT NULL,
        min_longitude REAL NOT NULL,
        max_longitude REAL NOT NULL,
        source_version TEXT NOT NULL,
        source_updated_at TEXT,
        imported_at TEXT NOT NULL,
        UNIQUE(source, source_id, class)
      );
      CREATE INDEX IF NOT EXISTS land_cover_class_idx ON land_cover_features(class);
      CREATE VIRTUAL TABLE IF NOT EXISTS land_cover_spatial_index USING rtree(
        row_id, min_longitude, max_longitude, min_latitude, max_latitude
      );
      CREATE TRIGGER IF NOT EXISTS land_cover_spatial_insert AFTER INSERT ON land_cover_features BEGIN
        INSERT OR REPLACE INTO land_cover_spatial_index VALUES(
          new.row_id,new.min_longitude,new.max_longitude,new.min_latitude,new.max_latitude
        );
      END;
      CREATE TRIGGER IF NOT EXISTS land_cover_spatial_update
        AFTER UPDATE OF min_longitude,max_longitude,min_latitude,max_latitude ON land_cover_features BEGIN
        UPDATE land_cover_spatial_index SET min_longitude=new.min_longitude,max_longitude=new.max_longitude,
          min_latitude=new.min_latitude,max_latitude=new.max_latitude WHERE row_id=new.row_id;
      END;
      CREATE TRIGGER IF NOT EXISTS land_cover_spatial_delete AFTER DELETE ON land_cover_features BEGIN
        DELETE FROM land_cover_spatial_index WHERE row_id=old.row_id;
      END;

      CREATE TABLE IF NOT EXISTS official_context_sources (
        source TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        asset_url TEXT NOT NULL,
        asset_checksum TEXT,
        imported_at TEXT NOT NULL,
        stats TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS image_discovery_cells (
        provider TEXT NOT NULL,
        cell_id TEXT NOT NULL,
        min_latitude REAL NOT NULL,
        max_latitude REAL NOT NULL,
        min_longitude REAL NOT NULL,
        max_longitude REAL NOT NULL,
        status TEXT NOT NULL,
        image_count INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        discovered_at TEXT,
        retry_after TEXT,
        PRIMARY KEY(provider, cell_id)
      );

      CREATE TABLE IF NOT EXISTS image_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        provider_image_id TEXT NOT NULL,
        capture_group_id TEXT NOT NULL,
        source_url TEXT NOT NULL,
        fetch_url TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        heading REAL,
        captured_at TEXT,
        author TEXT,
        license TEXT,
        image_sha256 TEXT,
        analysis_status TEXT NOT NULL DEFAULT 'pending',
        relevance_probability REAL,
        predictions TEXT,
        model_version TEXT,
        prompt_version TEXT,
        analyzed_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        discovered_at TEXT NOT NULL,
        UNIQUE(provider, provider_image_id)
      );
      CREATE INDEX IF NOT EXISTS image_observations_status_idx
        ON image_observations(analysis_status, discovered_at);
      CREATE INDEX IF NOT EXISTS image_observations_group_idx
        ON image_observations(provider, capture_group_id);

      CREATE TABLE IF NOT EXISTS bench_image_evidence (
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        image_observation_id INTEGER NOT NULL REFERENCES image_observations(id) ON DELETE CASCADE,
        distance_meters REAL NOT NULL,
        direct_view_eligible INTEGER NOT NULL DEFAULT 0,
        evidence_weight REAL NOT NULL DEFAULT 1,
        PRIMARY KEY(bench_row_id, image_observation_id)
      );
      CREATE INDEX IF NOT EXISTS bench_image_evidence_bench_idx
        ON bench_image_evidence(bench_row_id, distance_meters);

      CREATE TABLE IF NOT EXISTS bench_likely_metadata (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        land_context TEXT,
        land_context_probability REAL,
        canopy_context TEXT,
        canopy_probability REAL,
        lake_view_probability REAL,
        mountain_view_probability REAL,
        open_view_probability REAL,
        limited_view_probability REAL,
        buildings_probability REAL,
        road_rail_probability REAL,
        confidence TEXT NOT NULL DEFAULT 'low',
        evidence_group_count INTEGER NOT NULL DEFAULT 0,
        evidence_summary TEXT NOT NULL DEFAULT '[]',
        model_version TEXT,
        reconciler_version TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS likely_land_context_idx
        ON bench_likely_metadata(land_context, confidence);
      CREATE INDEX IF NOT EXISTS likely_lake_view_idx
        ON bench_likely_metadata(lake_view_probability, confidence);
      CREATE INDEX IF NOT EXISTS likely_mountain_view_idx
        ON bench_likely_metadata(mountain_view_probability, confidence);
      CREATE INDEX IF NOT EXISTS likely_open_view_idx
        ON bench_likely_metadata(open_view_probability, confidence);

      CREATE INDEX IF NOT EXISTS enrichments_land_context_idx
        ON bench_enrichments(land_context, waterfront, canopy_context);
    `,
  },
  {
    id: "0006_invalidate_legacy_forest_heuristic",
    sql: `
      UPDATE bench_enrichments
      SET in_forest=NULL,
          land_context='unknown',
          distance_forest_meters=NULL,
          environment_computed_at=NULL
      WHERE environment_computed_at IS NULL;
    `,
  },
  {
    id: "0007_accounts_bench_metadata_and_badges",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions(user_id, expires_at);

      ALTER TABLE benches ADD COLUMN name TEXT;
      ALTER TABLE benches ADD COLUMN dedication TEXT;
      ALTER TABLE benches ADD COLUMN location_name TEXT;
      ALTER TABLE benches ADD COLUMN location_key TEXT;
      ALTER TABLE benches ADD COLUMN location_postcode TEXT;
      ALTER TABLE benches ADD COLUMN location_canton TEXT;
      ALTER TABLE benches ADD COLUMN created_by_user_id INTEGER REFERENCES users(id);
      ALTER TABLE benches ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'verified';
      ALTER TABLE benches ADD COLUMN verified_at TEXT;
      ALTER TABLE benches ADD COLUMN removed_at TEXT;
      CREATE INDEX IF NOT EXISTS benches_location_idx ON benches(location_key);
      CREATE INDEX IF NOT EXISTS benches_verification_idx ON benches(verification_status, active);

      CREATE TABLE IF NOT EXISTS bench_confirmations (
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(bench_row_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS bench_removal_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        created_by_user_id INTEGER NOT NULL REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS bench_one_pending_removal
        ON bench_removal_requests(bench_row_id) WHERE status='pending';
      CREATE TABLE IF NOT EXISTS bench_removal_confirmations (
        request_id INTEGER NOT NULL REFERENCES bench_removal_requests(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(request_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS bench_metadata_edits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id),
        field TEXT NOT NULL CHECK(field IN ('name','dedication','location')),
        old_value TEXT,
        new_value TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_badges (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        badge_key TEXT NOT NULL,
        awarded_at TEXT NOT NULL,
        PRIMARY KEY(user_id, badge_key)
      );

      ALTER TABLE ratings ADD COLUMN user_id INTEGER REFERENCES users(id);
      ALTER TABLE corrections ADD COLUMN user_id INTEGER REFERENCES users(id);
      ALTER TABLE reports ADD COLUMN user_id INTEGER REFERENCES users(id);
      CREATE UNIQUE INDEX IF NOT EXISTS ratings_one_per_user
        ON ratings(bench_row_id, user_id) WHERE user_id IS NOT NULL;
    `,
  },
  {
    id: "0008_backfill_osm_names_and_dedications",
    sql: `
      UPDATE benches SET
        name=coalesce(name,nullif(json_extract(raw_tags,'$.name'),'')),
        dedication=coalesce(dedication,nullif(json_extract(raw_tags,'$.inscription'),''),nullif(json_extract(raw_tags,'$."memorial:text"'),'')),
        location_name=coalesce(location_name,nullif(json_extract(raw_tags,'$."addr:city"'),''),nullif(json_extract(raw_tags,'$.place'),'')),
        location_postcode=coalesce(location_postcode,nullif(json_extract(raw_tags,'$."addr:postcode"'),'')),
        location_canton=coalesce(location_canton,nullif(json_extract(raw_tags,'$."addr:state"'),''))
      WHERE json_valid(raw_tags);
      UPDATE benches SET location_key=lower(location_name) WHERE location_name IS NOT NULL AND location_key IS NULL;
    `,
  },
  {
    id: "0009_weather_buildings_and_view_v2",
    sql: `
      ALTER TABLE environment_features ADD COLUMN ground_elevation_meters REAL;
      ALTER TABLE environment_features ADD COLUMN eaves_elevation_meters REAL;
      ALTER TABLE environment_features ADD COLUMN roof_elevation_meters REAL;

      CREATE TABLE IF NOT EXISTS weather_snapshots (
        source TEXT NOT NULL,
        parameter TEXT NOT NULL,
        reference_at TEXT NOT NULL,
        valid_at TEXT NOT NULL,
        origin_easting REAL NOT NULL,
        origin_northing REAL NOT NULL,
        resolution_meters REAL NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        values_blob BLOB NOT NULL,
        nodata_value REAL,
        imported_at TEXT NOT NULL,
        PRIMARY KEY(source, parameter)
      );
      CREATE INDEX IF NOT EXISTS weather_snapshots_valid_idx ON weather_snapshots(valid_at);

      UPDATE bench_enrichments
      SET view_labels='["Eingeschränkte Aussicht"]', pipeline_version=NULL
      WHERE coalesce(building_obstruction_percent, 0) + coalesce(vegetation_obstruction_percent, 0) >= 50
        AND coalesce(view_labels, '') LIKE '%Bergblick%';
      UPDATE bench_enrichments SET pipeline_version=NULL
      WHERE pipeline_version IN ('3.0.0', 'geo-admin-horizon-1.0', 'GeoAdmin-Horizont v1');
    `,
  },
  {
    id: "0010_progressive_building_imports",
    sql: `
      CREATE TABLE IF NOT EXISTS building_import_cells (
        cell_key TEXT PRIMARY KEY,
        bounds TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        stats TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS building_source_assets (
        asset_id TEXT PRIMARY KEY,
        source_version TEXT NOT NULL,
        asset_url TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        stats TEXT NOT NULL DEFAULT '{}'
      );
    `,
  },
  {
    id: "0011_inline_bench_contributions",
    sql: `
      ALTER TABLE bench_metadata_edits RENAME TO bench_metadata_edits_legacy;
      CREATE TABLE bench_metadata_edits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id),
        field TEXT NOT NULL CHECK(field IN (
          'name','dedication','location','backrest','armrest','covered','wheelchair','material','seats','direction'
        )),
        old_value TEXT,
        new_value TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO bench_metadata_edits(id,bench_row_id,user_id,field,old_value,new_value,created_at)
        SELECT id,bench_row_id,user_id,field,old_value,new_value,created_at FROM bench_metadata_edits_legacy;
      DROP TABLE bench_metadata_edits_legacy;
      CREATE INDEX bench_metadata_edits_bench_field_idx
        ON bench_metadata_edits(bench_row_id,field,id DESC);
      CREATE INDEX bench_metadata_edits_user_idx
        ON bench_metadata_edits(user_id,created_at DESC);
    `,
  },
  {
    id: "0012_personal_trails_and_avatars",
    sql: `
      ALTER TABLE users ADD COLUMN avatar_seed TEXT NOT NULL DEFAULT '';
      UPDATE users SET avatar_seed=lower(hex(randomblob(8))) WHERE avatar_seed='';
    `,
  },
  {
    id: "0013_community_environment_observations",
    sql: `
      CREATE TABLE IF NOT EXISTS bench_light_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        choice TEXT NOT NULL CHECK(choice IN ('sun','shade','mixed')),
        observed_at TEXT NOT NULL,
        season TEXT NOT NULL CHECK(season IN ('spring','summer','autumn','winter')),
        day_phase TEXT NOT NULL CHECK(day_phase IN ('morning','day','evening')),
        cloud_cover REAL CHECK(cloud_cover IS NULL OR cloud_cover BETWEEN 0 AND 1),
        created_at TEXT NOT NULL,
        retracted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS light_observations_bench_context_idx
        ON bench_light_observations(bench_row_id,season,day_phase,observed_at DESC)
        WHERE retracted_at IS NULL;
      CREATE INDEX IF NOT EXISTS light_observations_user_idx
        ON bench_light_observations(user_id,observed_at DESC);

      CREATE TABLE IF NOT EXISTS bench_view_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('agreement','correction')),
        openness TEXT CHECK(openness IN ('wide','partial','enclosed')),
        sky TEXT CHECK(sky IN ('open','partial','closed')),
        relief TEXT CHECK(relief IN ('flat','gentle','strong')),
        water TEXT CHECK(water IN ('clear','some','none')),
        horizon TEXT CHECK(horizon IN ('open','trees','buildings','mixed')),
        naturalness TEXT CHECK(naturalness IN ('natural','mixed','built')),
        disturbance TEXT CHECK(disturbance IN ('quiet','some','strong')),
        season TEXT NOT NULL CHECK(season IN ('spring','summer','autumn','winter')),
        observed_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        retracted_at TEXT,
        CHECK(kind='agreement' OR (
          openness IS NOT NULL AND sky IS NOT NULL AND relief IS NOT NULL AND water IS NOT NULL
          AND horizon IS NOT NULL AND naturalness IS NOT NULL AND disturbance IS NOT NULL
        ))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS view_observations_one_active_per_user
        ON bench_view_observations(bench_row_id,user_id) WHERE retracted_at IS NULL;
      CREATE INDEX IF NOT EXISTS view_observations_bench_idx
        ON bench_view_observations(bench_row_id,observed_at DESC) WHERE retracted_at IS NULL;

      CREATE TABLE IF NOT EXISTS bench_environment_estimates (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        components TEXT NOT NULL,
        horizon TEXT NOT NULL,
        community_contributors INTEGER NOT NULL,
        confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
        model_version TEXT NOT NULL,
        computed_at TEXT NOT NULL
      );
    `,
  },
  {
    id: "0014_environment_amenities",
    // This only broadens an existing CHECK expression. Rebuilding the table
    // would copy the multi-gigabyte national geometry dataset during startup.
    unsafe: true,
    sql: `
      PRAGMA writable_schema=ON;
      UPDATE sqlite_schema
      SET sql=replace(
        sql,
        'CHECK(kind IN (''building'',''tree'',''water'',''forest'',''path'',''major_road''))',
        'CHECK(kind IN (''building'',''tree'',''water'',''forest'',''path'',''major_road'',''fireplace'',''waste_basket''))'
      )
      WHERE type='table' AND name='environment_features';
      PRAGMA writable_schema=RESET;
    `,
  },
  {
    id: "0015_bench_places_and_moments",
    sql: `
      CREATE TABLE IF NOT EXISTS bench_moments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('memory','recommendation','poem','local_fact','photo')),
        body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 500),
        photo_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        visible INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS bench_moments_bench_idx ON bench_moments(bench_row_id,created_at DESC);
      CREATE INDEX IF NOT EXISTS bench_moments_user_idx ON bench_moments(user_id,created_at DESC);

      CREATE TABLE IF NOT EXISTS bench_care_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('cleaned','good','repair','beautiful')),
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS bench_care_one_daily
        ON bench_care_actions(bench_row_id,user_id,kind,date(created_at));
      CREATE INDEX IF NOT EXISTS bench_care_bench_idx ON bench_care_actions(bench_row_id,created_at DESC);

      CREATE TABLE IF NOT EXISTS bench_follows (
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(bench_row_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS place_follows (
        location_key TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(location_key,user_id)
      );
    `,
  },
  {
    id: "0016_editable_nearby_amenities",
    sql: `
      ALTER TABLE benches ADD COLUMN fireplace_nearby INTEGER CHECK(fireplace_nearby IN (0,1));
      ALTER TABLE benches ADD COLUMN waste_basket_nearby INTEGER CHECK(waste_basket_nearby IN (0,1));

      ALTER TABLE bench_metadata_edits RENAME TO bench_metadata_edits_legacy;
      CREATE TABLE bench_metadata_edits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id),
        field TEXT NOT NULL CHECK(field IN (
          'name','dedication','location','backrest','armrest','covered','wheelchair',
          'fireplaceNearby','wasteBasketNearby','material','seats','direction'
        )),
        old_value TEXT,
        new_value TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO bench_metadata_edits(id,bench_row_id,user_id,field,old_value,new_value,created_at)
        SELECT id,bench_row_id,user_id,field,old_value,new_value,created_at FROM bench_metadata_edits_legacy;
      DROP TABLE bench_metadata_edits_legacy;
      CREATE INDEX bench_metadata_edits_bench_field_idx
        ON bench_metadata_edits(bench_row_id,field,id DESC);
      CREATE INDEX bench_metadata_edits_user_idx
        ON bench_metadata_edits(user_id,created_at DESC);
      CREATE INDEX benches_stay_amenities_idx ON benches(fireplace_nearby,waste_basket_nearby);
      CREATE INDEX IF NOT EXISTS environment_amenity_lookup_idx
        ON environment_features(kind,center_latitude,center_longitude);
    `,
  },
  {
    id: "0017_bench_confirmation_freshness",
    sql: `
      ALTER TABLE bench_confirmations ADD COLUMN last_seen_at TEXT;
    `,
  },
  {
    id: "0018_osm_provenance",
    sql: `
      ALTER TABLE benches ADD COLUMN osm_version INTEGER;
      ALTER TABLE benches ADD COLUMN osm_timestamp TEXT;
      ALTER TABLE benches ADD COLUMN osm_changeset INTEGER;
      UPDATE benches SET source_updated_at='' WHERE id LIKE 'osm-%';
    `,
  },
  ...knowledgeMigrations,
  {
    id: "0029_referral_invites",
    sql: `
      CREATE TABLE referral_invites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        inviter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX referral_invites_owner_idx ON referral_invites(inviter_user_id,created_at DESC);

      CREATE TABLE referrals (
        invite_id INTEGER NOT NULL REFERENCES referral_invites(id),
        inviter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        referred_user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(invite_id,referred_user_id),
        CHECK(inviter_user_id <> referred_user_id)
      );
      CREATE INDEX referrals_inviter_idx ON referrals(inviter_user_id,created_at DESC);
    `,
  },
  {
    id: "0030_bench_direction_estimates",
    sql: `
      CREATE TABLE bench_direction_estimates (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        bench_id TEXT NOT NULL,
        bench_latitude REAL NOT NULL,
        bench_longitude REAL NOT NULL,
        direction_degrees REAL NOT NULL CHECK(direction_degrees >= 0 AND direction_degrees < 360),
        top_probability REAL NOT NULL CHECK(top_probability >= 0 AND top_probability <= 1),
        entropy REAL NOT NULL CHECK(entropy >= 0),
        probabilities_json TEXT NOT NULL,
        signals_json TEXT NOT NULL,
        source_versions_json TEXT NOT NULL,
        analysis_run_id TEXT NOT NULL,
        method_version TEXT NOT NULL,
        computed_at TEXT NOT NULL,
        published_at TEXT NOT NULL
      );
      CREATE INDEX bench_direction_estimates_run_idx
        ON bench_direction_estimates(analysis_run_id,top_probability);
    `,
  },
  {
    id: "0031_bench_panorama_cache",
    sql: `
      CREATE TABLE bench_panorama_geometry (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        bench_id TEXT NOT NULL,
        bench_latitude REAL NOT NULL,
        bench_longitude REAL NOT NULL,
        geometry_key TEXT NOT NULL,
        artifact_path TEXT,
        status TEXT NOT NULL CHECK(status IN ('generating','ready','unavailable','stale','error')),
        complete INTEGER NOT NULL DEFAULT 0 CHECK(complete IN (0,1)),
        source_versions_json TEXT NOT NULL,
        algorithm_version TEXT NOT NULL,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        artifact_bytes INTEGER CHECK(artifact_bytes IS NULL OR artifact_bytes >= 0),
        started_at TEXT,
        generated_at TEXT,
        updated_at TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX bench_panorama_geometry_status_idx
        ON bench_panorama_geometry(status,updated_at,bench_row_id);
      CREATE INDEX bench_panorama_geometry_key_idx
        ON bench_panorama_geometry(geometry_key,status);

      CREATE TABLE bench_panorama_renders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        geometry_key TEXT NOT NULL,
        render_key TEXT NOT NULL UNIQUE,
        artifact_path TEXT,
        status TEXT NOT NULL CHECK(status IN ('generating','ready','stale','error')),
        style_version TEXT NOT NULL,
        center_azimuth_degrees REAL NOT NULL CHECK(center_azimuth_degrees >= 0 AND center_azimuth_degrees < 360),
        horizontal_fov_degrees REAL NOT NULL CHECK(horizontal_fov_degrees > 0 AND horizontal_fov_degrees <= 360),
        width INTEGER NOT NULL CHECK(width > 0),
        height INTEGER NOT NULL CHECK(height > 0),
        weather_bucket TEXT NOT NULL,
        solar_lunar_bucket TEXT NOT NULL,
        bench_variant TEXT NOT NULL,
        covered INTEGER CHECK(covered IN (0,1)),
        artifact_bytes INTEGER CHECK(artifact_bytes IS NULL OR artifact_bytes >= 0),
        generated_at TEXT,
        updated_at TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX bench_panorama_renders_bench_idx
        ON bench_panorama_renders(bench_row_id,status,updated_at DESC);
      CREATE INDEX bench_panorama_renders_geometry_idx
        ON bench_panorama_renders(geometry_key,status);

    `,
  },
  {
    id: "0032_bench_panorama_requests",
    sql: `
      CREATE TABLE bench_panorama_requests (
        bench_row_id INTEGER PRIMARY KEY REFERENCES benches(row_id) ON DELETE CASCADE,
        requested_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        last_attempt_at TEXT,
        last_error TEXT
      );
      CREATE INDEX bench_panorama_requests_priority_idx
        ON bench_panorama_requests(requested_at,attempts);
    `,
  },
  {
    id: "0033_panorama_artifacts_v2",
    sql: `
      ALTER TABLE bench_panorama_renders ADD COLUMN season_bucket TEXT NOT NULL DEFAULT 'summer';
      ALTER TABLE bench_panorama_renders ADD COLUMN artifact_format TEXT NOT NULL DEFAULT 'svg-gzip';
      ALTER TABLE bench_panorama_renders ADD COLUMN manifest_path TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN source_completeness TEXT NOT NULL DEFAULT 'partial'
        CHECK(source_completeness IN ('complete','partial'));

      ALTER TABLE bench_panorama_requests ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','leased','retry'));
      ALTER TABLE bench_panorama_requests ADD COLUMN priority INTEGER NOT NULL DEFAULT 100;
      ALTER TABLE bench_panorama_requests ADD COLUMN lease_owner TEXT;
      ALTER TABLE bench_panorama_requests ADD COLUMN lease_until TEXT;
      ALTER TABLE bench_panorama_requests ADD COLUMN next_attempt_at TEXT;
      CREATE INDEX bench_panorama_requests_lease_idx
        ON bench_panorama_requests(status,priority,requested_at,lease_until);

      CREATE TABLE bench_panorama_lightmaps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        geometry_key TEXT NOT NULL,
        light_key TEXT NOT NULL UNIQUE,
        solar_bucket TEXT NOT NULL,
        sun_azimuth_degrees REAL NOT NULL,
        sun_altitude_degrees REAL NOT NULL,
        artifact_path TEXT,
        status TEXT NOT NULL CHECK(status IN ('generating','ready','stale','error')),
        artifact_bytes INTEGER CHECK(artifact_bytes IS NULL OR artifact_bytes >= 0),
        generated_at TEXT,
        expires_at TEXT,
        updated_at TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX bench_panorama_lightmaps_bench_idx
        ON bench_panorama_lightmaps(bench_row_id,status,generated_at DESC);
      CREATE INDEX bench_panorama_lightmaps_expiry_idx
        ON bench_panorama_lightmaps(expires_at,status);
    `,
  },
  {
    id: "0034_bench_photo_submissions",
    sql: `
      CREATE TABLE bench_photo_submissions (
        id TEXT PRIMARY KEY,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        caption TEXT NOT NULL,
        photo_url TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('pending','processing','accepted','rejected')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        lease_token TEXT,
        lease_until TEXT,
        error_key TEXT,
        moment_id INTEGER REFERENCES bench_moments(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX bench_photo_submissions_queue_idx
        ON bench_photo_submissions(status,lease_until,created_at);
      CREATE INDEX bench_photo_submissions_user_idx
        ON bench_photo_submissions(user_id,created_at DESC);
    `,
  },
  {
    id: "0035_panorama_model",
    sql: `
      CREATE TABLE panorama_generations (
        id TEXT PRIMARY KEY,
        git_commit TEXT NOT NULL CHECK(length(git_commit) >= 7),
        state TEXT NOT NULL CHECK(state IN ('building','incoming','verified','active','superseded','failed')),
        source_versions_json TEXT NOT NULL,
        manifest_sha256 TEXT,
        artifact_count INTEGER NOT NULL DEFAULT 0 CHECK(artifact_count >= 0),
        artifact_bytes INTEGER NOT NULL DEFAULT 0 CHECK(artifact_bytes >= 0),
        created_at TEXT NOT NULL,
        verified_at TEXT,
        activated_at TEXT,
        error TEXT
      );
      CREATE UNIQUE INDEX panorama_one_active_generation_idx
        ON panorama_generations(state) WHERE state='active';

      CREATE TABLE panorama_generation_artifacts (
        generation_id TEXT NOT NULL REFERENCES panorama_generations(id) ON DELETE CASCADE,
        artifact_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('terrain','landscape','capsule','render','material','lightmap','index')),
        relative_path TEXT NOT NULL,
        sha256 TEXT NOT NULL CHECK(length(sha256)=64),
        artifact_bytes INTEGER NOT NULL CHECK(artifact_bytes >= 0),
        bench_row_id INTEGER REFERENCES benches(row_id) ON DELETE CASCADE,
        bench_id TEXT,
        bench_latitude REAL,
        bench_longitude REAL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(generation_id,artifact_key,kind)
      ) WITHOUT ROWID;
      CREATE INDEX panorama_generation_artifacts_bench_idx
        ON panorama_generation_artifacts(bench_row_id,generation_id,kind);

      CREATE TABLE panorama_dirty_cells (
        cell_id TEXT PRIMARY KEY,
        reason_mask INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 100,
        source_version TEXT,
        dirty_at TEXT NOT NULL,
        lease_owner TEXT,
        lease_until TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE INDEX panorama_dirty_cells_queue_idx
        ON panorama_dirty_cells(priority,dirty_at,lease_until);

      ALTER TABLE bench_panorama_geometry ADD COLUMN generation_id TEXT REFERENCES panorama_generations(id);
      ALTER TABLE bench_panorama_geometry ADD COLUMN capsule_format TEXT NOT NULL DEFAULT 'npz-json';
      ALTER TABLE bench_panorama_geometry ADD COLUMN artifact_sha256 TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN generation_id TEXT REFERENCES panorama_generations(id);
      ALTER TABLE bench_panorama_renders ADD COLUMN artifact_sha256 TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN material_key TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN material_path TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN material_sha256 TEXT;
      ALTER TABLE bench_panorama_renders ADD COLUMN material_bytes INTEGER;

      CREATE TRIGGER panorama_bench_insert_dirty AFTER INSERT ON benches WHEN new.active=1 BEGIN
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(new.longitude*20)/20,floor(new.latitude*20)/20),1,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|1,priority=min(priority,0),dirty_at=excluded.dirty_at;
      END;
      CREATE TRIGGER panorama_bench_move_dirty AFTER UPDATE OF latitude,longitude,active ON benches BEGIN
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(old.longitude*20)/20,floor(old.latitude*20)/20),1,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|1,priority=min(priority,0),dirty_at=excluded.dirty_at;
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(new.longitude*20)/20,floor(new.latitude*20)/20),1,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|1,priority=min(priority,0),dirty_at=excluded.dirty_at;
      END;
      CREATE TRIGGER panorama_environment_insert_dirty AFTER INSERT ON environment_features BEGIN
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,source_version,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(new.center_longitude*20)/20,floor(new.center_latitude*20)/20),2,50,new.imported_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|2,priority=min(priority,50),source_version=excluded.source_version,dirty_at=excluded.dirty_at;
      END;
      CREATE TRIGGER panorama_environment_update_dirty AFTER UPDATE OF center_latitude,center_longitude,height_meters,raw_tags,imported_at ON environment_features BEGIN
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,source_version,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(new.center_longitude*20)/20,floor(new.center_latitude*20)/20),2,50,new.imported_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|2,priority=min(priority,50),source_version=excluded.source_version,dirty_at=excluded.dirty_at;
      END;
      CREATE TRIGGER panorama_environment_delete_dirty AFTER DELETE ON environment_features BEGIN
        INSERT INTO panorama_dirty_cells(cell_id,reason_mask,priority,source_version,dirty_at)
        VALUES (printf('%.2f:%.2f',floor(old.center_longitude*20)/20,floor(old.center_latitude*20)/20),2,50,old.imported_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(cell_id) DO UPDATE SET reason_mask=reason_mask|2,priority=min(priority,50),source_version=excluded.source_version,dirty_at=excluded.dirty_at;
      END;
    `,
  },
  {
    id: "0036_panorama_bench_priority",
    sql: `
      DROP TRIGGER panorama_bench_insert_dirty;
      DROP TRIGGER panorama_bench_move_dirty;

      -- A bench's own viewpoint changes when it is added or moved. It does
      -- not change the terrain or buildings seen from neighbouring benches.
      CREATE TRIGGER panorama_bench_insert_request AFTER INSERT ON benches
        WHEN new.active=1 AND EXISTS(SELECT 1 FROM panorama_generations WHERE state='active') BEGIN
        INSERT INTO bench_panorama_requests(bench_row_id,requested_at,status,priority)
        VALUES(new.row_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'pending',0)
        ON CONFLICT(bench_row_id) DO UPDATE SET status='pending',priority=0,
          requested_at=excluded.requested_at,lease_owner=NULL,lease_until=NULL,next_attempt_at=NULL;
      END;
      CREATE TRIGGER panorama_bench_move_request AFTER UPDATE OF latitude,longitude,active ON benches
        WHEN new.active=1 AND EXISTS(SELECT 1 FROM panorama_generations WHERE state='active')
          AND (old.active<>new.active OR old.latitude<>new.latitude OR old.longitude<>new.longitude) BEGIN
        INSERT INTO bench_panorama_requests(bench_row_id,requested_at,status,priority)
        VALUES(new.row_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'pending',0)
        ON CONFLICT(bench_row_id) DO UPDATE SET status='pending',priority=0,
          requested_at=excluded.requested_at,lease_owner=NULL,lease_until=NULL,next_attempt_at=NULL;
      END;

      -- Prior bench-only events need not invalidate already-painted neighbours.
      -- Preserve cells that also contain environment changes.
      DELETE FROM panorama_dirty_cells WHERE reason_mask=1;
      UPDATE panorama_dirty_cells SET reason_mask=reason_mask & ~1 WHERE reason_mask & 1<>0;
    `,
  },
  {
    id: "0037_walk_drafts",
    sql: `
      CREATE TABLE walk_drafts (
        token_hash TEXT PRIMARY KEY CHECK(length(token_hash)=64),
        state_json TEXT NOT NULL,
        result_blob BLOB,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX walk_drafts_expiry_idx ON walk_drafts(expires_at);
    `,
  },
  {
    id: "0038_optional_rating_details",
    sql: `
      ALTER TABLE ratings RENAME TO ratings_before_optional_details;
      CREATE TABLE ratings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bench_row_id INTEGER NOT NULL REFERENCES benches(row_id) ON DELETE CASCADE,
        contributor_hash TEXT NOT NULL,
        overall INTEGER NOT NULL CHECK(overall BETWEEN 1 AND 5),
        view_score INTEGER CHECK(view_score BETWEEN 1 AND 5),
        comfort INTEGER CHECK(comfort BETWEEN 1 AND 5),
        quiet INTEGER CHECK(quiet BETWEEN 1 AND 5),
        note TEXT,
        visible INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        user_id INTEGER REFERENCES users(id),
        UNIQUE(bench_row_id, contributor_hash)
      );
      INSERT INTO ratings(id,bench_row_id,contributor_hash,overall,view_score,comfort,quiet,note,visible,created_at,updated_at,user_id)
        SELECT id,bench_row_id,contributor_hash,overall,view_score,comfort,quiet,note,visible,created_at,updated_at,user_id
        FROM ratings_before_optional_details;
      DROP TABLE ratings_before_optional_details;
      CREATE INDEX ratings_bench_visible_idx ON ratings(bench_row_id,visible);
      CREATE UNIQUE INDEX ratings_one_per_user ON ratings(bench_row_id,user_id) WHERE user_id IS NOT NULL;
    `,
  },
  {
    id: "0039_remove_admin_sessions",
    sql: `DROP TABLE IF EXISTS admin_sessions;`,
  },
  {
    id: "0040_food_places",
    sql: `
      CREATE TABLE food_places (
        source_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('restaurant','cafe','hut')),
        name TEXT,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        opening_hours TEXT
      ) WITHOUT ROWID;
      CREATE INDEX food_places_position_idx ON food_places(latitude,longitude);
    `,
  },
];

CREATE DATABASE IF NOT EXISTS `mpa_management_system`;
USE `mpa_management_system`;

CREATE TABLE `users` (
  `id` VARCHAR(64) PRIMARY KEY,
  `email` VARCHAR(255) NOT NULL UNIQUE,
  `name` VARCHAR(255) NOT NULL,
  `role` VARCHAR(32) NOT NULL,
  `avatar` VARCHAR(512),
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CHECK (`role` IN ('admin','staff'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpas` (
  `id` VARCHAR(64) PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `type` VARCHAR(32) NOT NULL,
  `ordinance_number` VARCHAR(128),
  `date_established` DATE,
  `area` DECIMAL(10,2),
  `barangay` VARCHAR(255),
  `status` VARCHAR(32) NOT NULL,
  `public_description` TEXT,
  `public_history` TEXT,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CHECK (`type` IN ('core','buffer','multiple-use','fishery-reserve')),
  CHECK (`status` IN ('active','pending','review'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_drafts` (
  `id` VARCHAR(64) PRIMARY KEY,
  `parent_mpa_id` VARCHAR(64),
  `name` VARCHAR(255) NOT NULL,
  `type` VARCHAR(32) NOT NULL,
  `ordinance_number` VARCHAR(128),
  `date_established` DATE,
  `area` DECIMAL(10,2),
  `barangay` VARCHAR(255),
  `status` VARCHAR(32) NOT NULL,
  `public_description` TEXT,
  `public_history` TEXT,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CHECK (`type` IN ('core','buffer','multiple-use','fishery-reserve')),
  CHECK (`status` IN ('active','pending','review')),
  FOREIGN KEY (`parent_mpa_id`) REFERENCES `mpas`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_ecosystems` (
  `mpa_id` VARCHAR(64) PRIMARY KEY,
  `mangrove` DECIMAL(10,2) NOT NULL DEFAULT 0,
  `seagrass` DECIMAL(10,2) NOT NULL DEFAULT 0,
  `coral_reef` DECIMAL(10,2) NOT NULL DEFAULT 0,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_polygon_points` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `mpa_id` VARCHAR(64) NOT NULL,
  `ring_index` INT NOT NULL DEFAULT 0,
  `point_index` INT NOT NULL,
  `latitude` DECIMAL(10,7) NOT NULL,
  `longitude` DECIMAL(10,7) NOT NULL,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_draft_polygon_points` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `draft_id` VARCHAR(64) NOT NULL,
  `ring_index` INT NOT NULL DEFAULT 0,
  `point_index` INT NOT NULL,
  `latitude` DECIMAL(10,7) NOT NULL,
  `longitude` DECIMAL(10,7) NOT NULL,
  FOREIGN KEY (`draft_id`) REFERENCES `mpa_drafts`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `management_effectiveness` (
  `id` VARCHAR(64) PRIMARY KEY,
  `mpa_id` VARCHAR(64) NOT NULL,
  `year` INT NOT NULL,
  `quarter` INT NOT NULL,
  `management_score` INT NOT NULL,
  `enforcement_score` INT NOT NULL,
  `community_score` INT NOT NULL,
  `ecological_score` INT NOT NULL,
  `overall_score` DECIMAL(5,2) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE CASCADE,
  CHECK (`quarter` BETWEEN 1 AND 4)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ordinances` (
  `id` VARCHAR(64) PRIMARY KEY,
  `number` VARCHAR(128) NOT NULL,
  `title` VARCHAR(512) NOT NULL,
  `date_enacted` DATE,
  `mpa_id` VARCHAR(64),
  `summary` TEXT,
  `is_active` BOOLEAN NOT NULL DEFAULT TRUE,
  `is_amended` BOOLEAN NOT NULL DEFAULT FALSE,
  `is_repealed` BOOLEAN NOT NULL DEFAULT FALSE,
  `is_replaced` BOOLEAN NOT NULL DEFAULT FALSE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_ordinance_requests` (
  `id` VARCHAR(64) PRIMARY KEY,
  `request_type` VARCHAR(32) NOT NULL,
  `target_id` VARCHAR(64),
  `ordinance_number` VARCHAR(128),
  `ordinance_title` VARCHAR(512),
  `ordinance_date_enacted` DATE,
  `mpa_id` VARCHAR(64),
  `summary` TEXT,
  `is_active` BOOLEAN NOT NULL DEFAULT TRUE,
  `is_amended` BOOLEAN NOT NULL DEFAULT FALSE,
  `is_repealed` BOOLEAN NOT NULL DEFAULT FALSE,
  `is_replaced` BOOLEAN NOT NULL DEFAULT FALSE,
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `requested_by` VARCHAR(255),
  `requested_by_user_id` VARCHAR(64),
  `requested_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_by` VARCHAR(64),
  `reviewed_at` TIMESTAMP,
  `rejection_reason` TEXT,
  FOREIGN KEY (`target_id`) REFERENCES `ordinances`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`requested_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`request_type` IN ('create','update','delete')),
  CHECK (`status` IN ('pending','approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_boundary_request_payloads` (
  `id` VARCHAR(64) PRIMARY KEY,
  `mpa_id` VARCHAR(64),
  `name` VARCHAR(255) NOT NULL,
  `type` VARCHAR(32) NOT NULL,
  `ordinance_number` VARCHAR(128),
  `date_established` DATE,
  `area` DECIMAL(10,2),
  `barangay` VARCHAR(255),
  `status` VARCHAR(32) NOT NULL,
  `public_description` TEXT,
  `public_history` TEXT,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`mpa_id`) REFERENCES `mpas`(`id`) ON DELETE SET NULL,
  CHECK (`status` IN ('active','pending','review')),
  CHECK (`type` IN ('core','buffer','multiple-use','fishery-reserve'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_boundary_requests` (
  `id` VARCHAR(64) PRIMARY KEY,
  `action` VARCHAR(32) NOT NULL,
  `payload_id` VARCHAR(64) NOT NULL,
  `previous_payload_id` VARCHAR(64),
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `submitted_by` VARCHAR(64),
  `submitted_by_name` VARCHAR(255) NOT NULL,
  `submitted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_by` VARCHAR(64),
  `reviewed_by_name` VARCHAR(255),
  `reviewed_at` TIMESTAMP,
  `rejection_reason` TEXT,
  FOREIGN KEY (`payload_id`) REFERENCES `mpa_boundary_request_payloads`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`previous_payload_id`) REFERENCES `mpa_boundary_request_payloads`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`submitted_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`action` IN ('create','update','delete')),
  CHECK (`status` IN ('pending','approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `mpa_boundary_request_geometries` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `payload_id` VARCHAR(64) NOT NULL,
  `ring_index` INT NOT NULL DEFAULT 0,
  `point_index` INT NOT NULL,
  `latitude` DECIMAL(10,7) NOT NULL,
  `longitude` DECIMAL(10,7) NOT NULL,
  FOREIGN KEY (`payload_id`) REFERENCES `mpa_boundary_request_payloads`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `generic_records` (
  `id` VARCHAR(64) PRIMARY KEY,
  `title` VARCHAR(255) NOT NULL,
  `description` TEXT NOT NULL,
  `category` VARCHAR(128) NOT NULL,
  `created_by` VARCHAR(64),
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `record_requests` (
  `id` VARCHAR(64) PRIMARY KEY,
  `action` VARCHAR(32) NOT NULL,
  `record_id` VARCHAR(64),
  `requested_title` VARCHAR(255),
  `requested_description` TEXT,
  `requested_category` VARCHAR(128),
  `previous_record_id` VARCHAR(64),
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `submitted_by` VARCHAR(64),
  `submitted_by_name` VARCHAR(255) NOT NULL,
  `submitted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_by` VARCHAR(64),
  `reviewed_by_name` VARCHAR(255),
  `reviewed_at` TIMESTAMP,
  `rejection_reason` TEXT,
  `justification` TEXT,
  `approval_notes` TEXT,
  FOREIGN KEY (`record_id`) REFERENCES `generic_records`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`previous_record_id`) REFERENCES `generic_records`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`submitted_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`action` IN ('create','update','delete')),
  CHECK (`status` IN ('pending','approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `staff_notifications` (
  `id` VARCHAR(64) PRIMARY KEY,
  `user_id` VARCHAR(64) NOT NULL,
  `message` TEXT NOT NULL,
  `mpa_name` VARCHAR(255),
  `type` VARCHAR(32) NOT NULL,
  `read` BOOLEAN NOT NULL DEFAULT FALSE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  CHECK (`type` IN ('approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `citizen_reports` (
  `id` VARCHAR(64) PRIMARY KEY,
  `category` VARCHAR(128) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `description` TEXT NOT NULL,
  `location` VARCHAR(255),
  `status` VARCHAR(64) NOT NULL,
  `verification_status` VARCHAR(32) NOT NULL DEFAULT 'new',
  `submitted_by` VARCHAR(255),
  `submitted_by_user_id` VARCHAR(64),
  `submitted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `staff_notes` TEXT,
  `admin_notes` TEXT,
  FOREIGN KEY (`submitted_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`verification_status` IN ('new','under_review','verified','flagged','approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `field_incidents` (
  `id` VARCHAR(64) PRIMARY KEY,
  `violation_type` VARCHAR(128) NOT NULL,
  `severity` VARCHAR(32) NOT NULL,
  `suspects` TEXT,
  `evidence` TEXT,
  `location` VARCHAR(255) NOT NULL,
  `notes` TEXT,
  `reported_by` VARCHAR(64),
  `reported_by_name` VARCHAR(255),
  `reported_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`reported_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`severity` IN ('Low','Medium','High','Critical'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `audit_logs` (
  `id` VARCHAR(64) PRIMARY KEY,
  `user_id` VARCHAR(64),
  `user_name` VARCHAR(255),
  `action` VARCHAR(255) NOT NULL,
  `timestamp` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `status` VARCHAR(32) NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  CHECK (`status` IN ('Success','Failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX `idx_users_email` ON `users`(`email`);
CREATE INDEX `idx_mpas_status` ON `mpas`(`status`);
CREATE INDEX `idx_mpas_type` ON `mpas`(`type`);
CREATE INDEX `idx_mpa_polygon_points_mpa_id` ON `mpa_polygon_points`(`mpa_id`);
CREATE INDEX `idx_mpa_draft_polygon_points_draft_id` ON `mpa_draft_polygon_points`(`draft_id`);
CREATE INDEX `idx_mpa_ecosystems_mpa_id` ON `mpa_ecosystems`(`mpa_id`);
CREATE INDEX `idx_ordinances_mpa_id` ON `ordinances`(`mpa_id`);
CREATE INDEX `idx_mpa_ordinance_requests_status` ON `mpa_ordinance_requests`(`status`);
CREATE INDEX `idx_mpa_ordinance_requests_mpa_id` ON `mpa_ordinance_requests`(`mpa_id`);
CREATE INDEX `idx_mpa_boundary_requests_status` ON `mpa_boundary_requests`(`status`);
CREATE INDEX `idx_mpa_boundary_requests_submitted_by` ON `mpa_boundary_requests`(`submitted_by`);
CREATE INDEX `idx_record_requests_status` ON `record_requests`(`status`);
CREATE INDEX `idx_record_requests_submitted_by` ON `record_requests`(`submitted_by`);
CREATE INDEX `idx_staff_notifications_user_id_read` ON `staff_notifications`(`user_id`,`read`);
CREATE INDEX `idx_citizen_reports_verification_status` ON `citizen_reports`(`verification_status`);
CREATE INDEX `idx_citizen_reports_submitted_at` ON `citizen_reports`(`submitted_at`);
CREATE INDEX `idx_field_incidents_reported_by` ON `field_incidents`(`reported_by`);
CREATE INDEX `idx_audit_logs_user_id` ON `audit_logs`(`user_id`);
CREATE INDEX `idx_management_effectiveness_mpa_year_quarter` ON `management_effectiveness`(`mpa_id`,`year`,`quarter`);

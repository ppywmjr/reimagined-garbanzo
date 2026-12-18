# Course Endpoints

## GET /courses

Get all published courses with pagination.

### Authentication
- **Not required** (public endpoint)

### Query Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | integer | Number of results (default: 10, max: 100) |
| `offset` | integer | Number of results to skip (default: 0) |

### Request Example

```bash
curl "http://localhost:3000/courses?limit=10&offset=0"
```

### Success Response (200 OK)

```json
{
  "success": true,
  "data": [
    {
      "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "title": "Introduction to Video Production",
      "description": "Learn the basics of video production",
      "thumbnail": "https://example.com/thumb1.jpg",
      "sortOrder": 0,
      "isFree": false,
      "teaserVideo": {
        "id": "c3d4e5f6-a7b8-9012-cdef-123456789012",
        "title": "Getting Started",
        "url": "https://youtube.com/watch?v=abc123",
        "thumbnail": "https://example.com/thumb.jpg"
      },
      "plans": [
        {
          "id": "e5f6a7b8-c9d0-1234-efab-567890abcdef",
          "name": "Video Production Monthly",
          "pricePence": 1999,
          "billingInterval": "monthly",
          "isFree": false,
          "isActive": true
        }
      ]
    },
    {
      "id": "b2c3d4e5-f6a7-8901-bcde-f12345678901",
      "title": "Advanced Editing Techniques",
      "description": "Master advanced editing skills",
      "thumbnail": "https://example.com/thumb2.jpg",
      "sortOrder": 1,
      "plans": []
    }
  ],
  "pagination": {
    "total": 2,
    "limit": 10,
    "offset": 0,
    "hasMore": false
  }
}
```

**Notes**:
- Only published courses (`is_published = true`) are returned.
- `isFree` marks courses that are entirely watchable without a subscription.
- `teaserVideo` is the course's free sample video (watchable without a
  subscription on otherwise paid courses), or `null` when none is set.
- Each course carries a `plans` array: the **active** plans linked to it, with
  the commercial summary (`id`, `name`, `pricePence`, `billingInterval`,
  `isFree`, `isActive`). Pricing belongs to plans - a course linked to several
  plans lists each of them - and the array is empty when no active plan links
  to the course. This lets clients render pricing and subscribe actions
  without walking the plan↔course relationship themselves.

## GET /courses/:id

Get a specific published course by ID.

### Authentication
- **Not required** (public endpoint)

### Path Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Course's database ID |

### Request Example

```bash
curl http://localhost:3000/courses/a1b2c3d4-e5f6-7890-abcd-ef1234567890
```

### Success Response (200 OK)

```json
{
  "success": true,
  "data": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "title": "Introduction to Video Production",
    "description": "Learn the basics of video production",
    "thumbnail": "https://example.com/thumb1.jpg",
    "sortOrder": 0,
    "isFree": false,
    "teaserVideo": {
      "id": "c3d4e5f6-a7b8-9012-cdef-123456789012",
      "title": "Getting Started",
      "url": "https://youtube.com/watch?v=abc123",
      "thumbnail": "https://example.com/thumb.jpg"
    },
    "plans": [
      {
        "id": "e5f6a7b8-c9d0-1234-efab-567890abcdef",
        "name": "Video Production Monthly",
        "pricePence": 1999,
        "billingInterval": "monthly",
        "isFree": false,
        "isActive": true
      }
    ]
  }
}
```

**Note**: `plans` contains the active plans linked to this course (see
[GET /courses](#get-courses) for the shape). It is an empty array when no
active plan links to the course - the course is still returned with its
public syllabus, and clients should hide subscribe actions in that case.

### Error Responses

**400 Bad Request** - Invalid UUID format:
```json
{
  "success": false,
  "error": "Invalid course ID format"
}
```

**404 Not Found** - Course doesn't exist or is not published:
```json
{
  "success": false,
  "error": "Course not found"
}
```

## GET /courses/:id/videos

Get all videos in a course with pagination. Includes user's watch progress if authenticated. Each video carries an `isLocked` flag computed from entitlement.

### Authentication
- **Optional**: Clerk JWT token for personalized progress data

### Access rules (`isLocked`)

A video is unlocked (`isLocked: false`) when any of the following holds:
- the course `isFree` — every video is unlocked for everyone;
- the caller has an active subscription covering the course;
- the video is the course's `teaserVideo` — free sample, unlocked for everyone.

Otherwise the video is locked (`isLocked: true`).

### Path Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Course's database ID |

### Query Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | integer | Number of results (default: 10, max: 100) |
| `offset` | integer | Number of results to skip (default: 0) |

### Request Example

```bash
# Without authentication (no progress data)
curl "http://localhost:3000/courses/a1b2c3d4-e5f6-7890-abcd-ef1234567890/videos?limit=10&offset=0"

# With authentication (includes progress data)
curl -H "Authorization: Bearer <clerk-jwt-token>" \
  "http://localhost:3000/courses/a1b2c3d4-e5f6-7890-abcd-ef1234567890/videos?limit=10&offset=0"
```

### Success Response (200 OK) - Without Authentication

```json
{
  "success": true,
  "data": [
    {
      "courseId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "videoId": "c3d4e5f6-a7b8-9012-cdef-123456789012",
      "position": 1,
      "video": {
        "id": "c3d4e5f6-a7b8-9012-cdef-123456789012",
        "title": "Getting Started",
        "url": "https://youtube.com/watch?v=abc123",
        "thumbnail": "https://example.com/thumb.jpg",
        "createdAt": "2026-06-19T08:00:00.000Z",
        "updatedAt": "2026-06-19T08:00:00.000Z",
        "userProgress": []
      }
    },
    {
      "courseId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "videoId": "d4e5f6a7-b8c9-0123-defa-234567890123",
      "position": 2,
      "video": {
        "id": "d4e5f6a7-b8c9-0123-defa-234567890123",
        "title": "Advanced Topics",
        "url": "https://youtube.com/watch?v=def456",
        "thumbnail": "https://example.com/thumb2.jpg",
        "createdAt": "2026-06-19T08:00:00.000Z",
        "updatedAt": "2026-06-19T08:00:00.000Z",
        "userProgress": []
      }
    }
  ],
  "pagination": {
    "total": 2,
    "limit": 10,
    "offset": 0,
    "hasMore": false
  }
}
```

### Success Response (200 OK) - With Authentication

```json
{
  "success": true,
  "data": [
    {
      "courseId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "videoId": "c3d4e5f6-a7b8-9012-cdef-123456789012",
      "position": 1,
      "video": {
        "id": "c3d4e5f6-a7b8-9012-cdef-123456789012",
        "title": "Getting Started",
        "url": "https://youtube.com/watch?v=abc123",
        "thumbnail": "https://example.com/thumb.jpg",
        "createdAt": "2026-06-19T08:00:00.000Z",
        "updatedAt": "2026-06-19T08:00:00.000Z",
        "userProgress": [
          {
            "userId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
            "videoId": "c3d4e5f6-a7b8-9012-cdef-123456789012",
            "watched": true,
            "progressSecs": 0,
            "updatedAt": "2026-06-20T10:30:00.000Z"
          }
        ]
      }
    },
    {
      "courseId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "videoId": "d4e5f6a7-b8c9-0123-defa-234567890123",
      "position": 2,
      "video": {
        "id": "d4e5f6a7-b8c9-0123-defa-234567890123",
        "title": "Advanced Topics",
        "url": "https://youtube.com/watch?v=def456",
        "thumbnail": "https://example.com/thumb2.jpg",
        "createdAt": "2026-06-19T08:00:00.000Z",
        "updatedAt": "2026-06-19T08:00:00.000Z",
        "userProgress": [
          {
            "userId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
            "videoId": "d4e5f6a7-b8c9-0123-defa-234567890123",
            "watched": false,
            "progressSecs": 60,
            "updatedAt": "2026-06-20T10:35:00.000Z"
          }
        ]
      }
    }
  ],
  "pagination": {
    "total": 2,
    "limit": 10,
    "offset": 0,
    "hasMore": false
  }
}
```

## GET /courses/:id/videos/:videoId

Public read of a single course video, used by the watch page for logged-out visitors. Serves the video only when it is free to watch: any video on a free course, or a paid course's teaser video. Progress fields are never returned — progress tracking requires authentication.

### Authentication
- **Not required** (public endpoint)

### Path Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Course's database ID |
| `videoId` | UUID | Video's database ID |

### Success Response (200 OK)

```json
{
  "success": true,
  "data": {
    "id": "c3d4e5f6-a7b8-9012-cdef-123456789012",
    "title": "Getting Started",
    "url": "https://youtube.com/watch?v=abc123",
    "thumbnail": "https://example.com/thumb.jpg"
  }
}
```

### Error Responses

**400 Bad Request** - Invalid course or video UUID format.

**404 Not Found** - Course doesn't exist / is not published, or the video is not part of the course:
```json
{
  "success": false,
  "error": "Video not found"
}
```

**403 Forbidden** - Video exists in the course but requires a subscription:
```json
{
  "success": false,
  "error": "Video is not available without a subscription"
}
```

## POST /courses

Create a course.

### Authentication
- **Required**: Clerk JWT of a super admin **and** the internal API key. Non-admins get **403**; missing session gets **401**.

### Request Body

```typescript
{
  title: string;              // 1-200 chars
  description?: string;
  thumbnail?: string;         // URL
  sortOrder?: number;         // integer >= 0, default 0
  isPublished?: boolean;      // default false
  isFree?: boolean;           // default false
}
```

A teaser video cannot be set at creation (the course has no videos yet) — link videos first, then set `teaserVideoId` via PATCH.

## PATCH /courses/:id

Update a course. Admin-gated like POST.

### Request Body

```typescript
{
  title?: string;
  description?: string;
  thumbnail?: string;
  sortOrder?: number;
  isPublished?: boolean;
  isFree?: boolean;
  teaserVideoId?: string | null;  // UUID of a video in this course; null clears
}
```

`teaserVideoId` must reference a video linked to this course, otherwise **400**:
```json
{
  "success": false,
  "error": "Teaser video must belong to this course"
}
```

## Implementation

See [`src/routes/courseRoutes.ts`](../../src/routes/courseRoutes.ts) for the route handler and [`src/services/courseService.ts`](../../src/services/courseService.ts) for business logic.
/*
 * 各平台的字数、张数、封面比例、可见范围（自媒体分发设计稿 §3.3、§3.4）。界面用它计数和标红，Bot 用它决定哪些平台要单独改。数值来自 Qiao 的 social-publish 技能（platforms/*.md），null = 以页面为准（还没实测出准数）。实测有出入时两边一起改。
 * home：创作者后台首页（账号登录、检查登录状态时打开）；topicMax：话题个数上限（多出来的不会变成话题）。
 * 界面用 <script> 加载（沙箱页面不能 fetch），Bot 直接读这个文件：等号后面就是 JSON。
 */
globalThis.PUBLISH_PLATFORMS = {
  "platforms": [
    {
      "id": "douyin",
      "name": "抖音",
      "mark": "抖",
      "color": 6,
      "video": {
        "title": 30,
        "titleMin": null,
        "desc": 1000,
        "tags": "inline",
        "covers": [
          "3:4",
          "4:3"
        ],
        "topicMax": 5
      },
      "images": {
        "title": 30,
        "desc": 1000,
        "max": null,
        "topicMax": 5
      },
      "visibility": [
        [
          "public",
          "公开"
        ],
        [
          "friends",
          "好友可见"
        ],
        [
          "private",
          "仅自己可见"
        ]
      ],
      "schedule": true,
      "home": "https://creator.douyin.com/"
    },
    {
      "id": "xiaohongshu",
      "name": "小红书",
      "mark": "红",
      "color": 5,
      "video": {
        "title": 20,
        "titleMin": null,
        "desc": 1000,
        "tags": "inline",
        "covers": [
          "3:4"
        ]
      },
      "images": {
        "title": 20,
        "desc": 1000,
        "max": 18
      },
      "visibility": [
        [
          "public",
          "公开"
        ],
        [
          "private",
          "仅自己可见"
        ]
      ],
      "schedule": true,
      "home": "https://creator.xiaohongshu.com/"
    },
    {
      "id": "channels",
      "name": "视频号",
      "mark": "视",
      "color": 4,
      "video": {
        "title": 16,
        "titleMin": 6,
        "titleLabel": "短标题",
        "desc": 1000,
        "tags": "inline",
        "covers": [
          "3:4"
        ]
      },
      "images": {
        "title": null,
        "desc": 1000,
        "max": null
      },
      "visibility": null,
      "schedule": true,
      "home": "https://channels.weixin.qq.com/"
    },
    {
      "id": "kuaishou",
      "name": "快手",
      "mark": "快",
      "color": 9,
      "video": {
        "title": 0,
        "desc": 500,
        "tags": "inline",
        "covers": [
          "3:4"
        ]
      },
      "images": {
        "title": 0,
        "desc": 500,
        "max": null
      },
      "visibility": [
        [
          "public",
          "公开"
        ],
        [
          "friends",
          "好友可见"
        ],
        [
          "private",
          "仅自己可见"
        ]
      ],
      "schedule": true,
      "home": "https://cp.kuaishou.com/"
    },
    {
      "id": "bilibili",
      "name": "B站",
      "mark": "B",
      "color": 0,
      "video": {
        "title": 80,
        "desc": 2000,
        "tags": "field",
        "tagMax": 10,
        "covers": [
          "16:9"
        ],
        "zone": true,
        "declare": true,
        "coverNote": "首页推荐从中间裁 4:3：标题和主体放在中间 4:3 的范围里"
      },
      "images": {
        "title": 0,
        "desc": null,
        "max": null
      },
      "visibility": [
        [
          "public",
          "公开"
        ],
        [
          "private",
          "仅自己可见"
        ]
      ],
      "schedule": true,
      "home": "https://member.bilibili.com/"
    }
  ]
};

/**
 * @param {{ env: (key: string, defaultValue?: any) => any }} param0
 */
module.exports = ({ env }) => ({
    'users-permissions': {
        config: {
            jwtSecret: env('JWT_SECRET'),
        },
    },

    upload: {
        config: {
            provider: 'aws-s3',

            providerOptions: {
                s3Options: {
                    credentials: {
                        accessKeyId: env('AWS_ACCESS_KEY_ID'),
                        secretAccessKey: env('AWS_SECRET_ACCESS_KEY'),
                    },

                    region: env('AWS_REGION'),

                    params: {
                        Bucket: env('AWS_BUCKET'),
                        // Private files: Strapi hands out signed links that expire
                        // (AWS_SIGNED_URL_EXPIRES seconds, default 5 minutes).
                        ACL: env('AWS_ACL', 'private'),
                        signedUrlExpires: env.int('AWS_SIGNED_URL_EXPIRES', 300),
                    },
                },
            },

            actionOptions: {
                upload: {},
                uploadStream: {},
                delete: {},
            },
        },
    },
});